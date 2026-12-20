    // Only media the extension itself floated (wrapped) or a verified Artplayer video may be
    // driven by quality/HLS/source switching. The page's first video/audio is never a fallback:
    // with nothing floating it would silently change an unrelated element.
    const getFloatingVideo = () => {
        const wrapped = document.querySelector('#fvp-wrapper video, #fvp-wrapper audio');
        if (wrapped) return wrapped;
        const artVideo = window.artInstance && window.artInstance.video;
        return artVideo || null;
    };
    // URLs the floating media element itself declares: its src/currentSrc, the data-* candidate
    // pool the detector harvests, and every <source> child's src/data-*. The legitimate
    // attach-hls sender resolves exactly this pool against the page — often a cross-origin CDN —
    // so the allowlist must cover the whole pool, not just currentSrc/src (which are empty in
    // precisely the case the sender fires: media with data-*/<source> candidates but no src yet).
    const MEDIA_URL_KEYS = [
        ['source', 'data-source'],
        ['src', 'data-src'],
        ['videoSrc', 'data-video-src'],
        ['url', 'data-url'],
        ['file', 'data-file'],
        ['hls', 'data-hls'],
        ['mp4', 'data-mp4'],
        ['original', 'data-original']
    ];
    const collectMediaOwnUrls = (video) => {
        const urls = new Set();
        const add = (value) => {
            if (!value || typeof value !== 'string') return;
            try {
                urls.add(new URL(value.trim(), location.href).href);
            } catch {
                // Unparseable candidates never match a parsed attach URL.
            }
        };
        const addFrom = (element) => {
            if (!element) return;
            add(element.src);
            add(element.getAttribute?.('src'));
            for (const [datasetKey, attribute] of MEDIA_URL_KEYS) {
                add(element.dataset?.[datasetKey]);
                add(element.getAttribute?.(attribute));
            }
        };
        add(video.currentSrc);
        addFrom(video);
        try {
            for (const sourceElement of video.querySelectorAll?.('source') || []) {
                addFrom(sourceElement);
            }
        } catch {
            // A hostile or broken media subtree must not break the guard.
        }
        return urls;
    };
    const isFloatingMediaOwnUrl = (href) => {
        const video = getFloatingVideo();
        if (!video) return false;
        try {
            return collectMediaOwnUrls(video).has(href);
        } catch {
            return false;
        }
    };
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
        let player;
        try {
            player = video?.player || video?.__player || (video ? window.videojs?.getPlayer?.(video.id || video.getAttribute?.('id')) : undefined);
        } catch {
            return null;
        }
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

    // One throwing detector must not break resolution of the others (or the reply entirely).
    const tryDetectQualityPlayer = (detect) => {
        try {
            return detect();
        } catch {
            return null;
        }
    };

    const resolveQualityController = () => {
        const video = getFloatingVideo();
        return (
            tryDetectQualityPlayer(() => detectYouTubePlayer()) ||
            tryDetectQualityPlayer(() => detectVideoJsPlayer(video)) ||
            tryDetectQualityPlayer(() => detectHlsPlayer(video)) ||
            tryDetectQualityPlayer(() => detectShakaPlayer(video)) ||
            tryDetectQualityPlayer(() => detectPlyrPlayer(video)) ||
            tryDetectQualityPlayer(() => detectSourceLevels(video))
        );
    };

    const handleGetQuality = () => {
        let levels = [];
        try {
            const controller = resolveQualityController();
            levels = controller ? uniqueLevels(controller.getLevels() || []) : [];
        } catch {
            levels = [];
        }
        postBridgeMessage({ type: 'fvp-page-quality-result', detail: levels });
    };

    const FVP_QUALITY_TYPES = new Set(['yt', 'videojs', 'hls', 'shaka', 'plyr', 'src']);
    const handleSetQuality = (item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return;
        if (typeof item.type !== 'string' || !FVP_QUALITY_TYPES.has(item.type)) return;
        if (typeof item.value === 'number') {
            if (!Number.isFinite(item.value)) return;
        } else if (typeof item.value !== 'string' || item.value.length === 0 || item.value.length > 2048) return;
        if (item.label !== undefined && typeof item.label !== 'string') return;
        if (item.active !== undefined && typeof item.active !== 'boolean') return;
        const controller = resolveQualityController();
        if (!controller) return;
        // Only accept a level the player itself currently offers — never an arbitrary
        // value (e.g. a foreign URL that would be assigned to video.src).
        const key = `${item.type}:${String(item.value)}`;
        let known;
        try {
            known = (controller.getLevels() || []).find((level) => `${level.type}:${String(level.value)}` === key);
        } catch {
            return;
        }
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
        // Unfloat/destroy also invalidates any pending seek confirmation (page-api-seek.js).
        try {
            if (typeof cancelPendingSeekConfirm === 'function') cancelPendingSeekConfirm();
        } catch {
            // The seek section may not be loaded yet during initial script setup.
        }
        if (!attachedHls) return;
        try {
            attachedHls.destroy();
        } catch {
            /* ignore */
        }
        attachedHls = null;
    };

    const handleAttachHls = (source) => {
        if (!source || typeof source !== 'string' || source.length > 8192 || /[\s\u0000-\u001f\u007f]/.test(source)) return;
        let parsedUrl;
        try {
            parsedUrl = new URL(source);
        } catch {
            return;
        }
        // Keep the existing http(s) behaviour for legitimate senders (the sender only ever sends
        // an absolute URL resolved against the page), but reject anything that is not a parsed
        // http: / https: URL with a hostname (no javascript:, data:, relative or malformed URLs).
        if ((parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') || !parsedUrl.hostname) return;
        source = parsedUrl.href;
        const video = getFloatingVideo();
        if (!video) return;
        // Same-window page scripts share this bridge, so a syntactically valid foreign URL is not
        // enough: only same-origin URLs or URLs the floating media element itself declares
        // (src/data-*/<source> pool, resolved) may be attached.
        if (parsedUrl.origin !== location.origin && !isFloatingMediaOwnUrl(source)) return;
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
