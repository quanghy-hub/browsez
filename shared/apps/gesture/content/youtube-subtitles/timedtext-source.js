(() => {
    const ext = globalThis.GestureExtension;
    const youtubeSubtitles = (ext.youtubeSubtitles = ext.youtubeSubtitles || {});

    const cache = new Map();
    const CACHE_TTL_MS = 30 * 60 * 1000;

    const normalizeCueText = (text) =>
        String(text || '')
            .replace(/\s+/g, ' ')
            .trim();

    const getVideoId = (video) => {
        const candidates = [
            video?.dataset?.videoId,
            video?.getAttribute?.('data-video-id'),
            new URL(globalThis.location?.href || 'https://www.youtube.com/', 'https://www.youtube.com/').searchParams.get('v')
        ];
        return candidates.map((value) => String(value || '').trim()).find(Boolean) || '';
    };

    const getPlayerResponses = () => {
        const responses = [];
        const add = (value) => {
            if (!value) return;
            if (typeof value === 'string') {
                try {
                    responses.push(JSON.parse(value));
                } catch {
                    // JSON hỏng: bỏ qua payload này.
                }
                return;
            }
            if (typeof value === 'object') {
                responses.push(value);
            }
        };
        add(globalThis.ytInitialPlayerResponse);
        add(globalThis.ytplayer?.config?.args?.player_response);
        try {
            add(globalThis.ytcfg?.get?.('PLAYER_RESPONSE'));
        } catch {
            // ytcfg chưa sẵn sàng: dùng các nguồn còn lại.
        }
        return responses;
    };

    const getCaptionTracks = () => {
        for (const response of getPlayerResponses()) {
            const tracks = response?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
            if (Array.isArray(tracks) && tracks.length) {
                return tracks;
            }
        }
        return [];
    };

    const sameLanguage = (a, b) => {
        const left = String(a || '').toLowerCase();
        const right = String(b || '').toLowerCase();
        return !!left && !!right && (left === right || left.startsWith(`${right}-`) || right.startsWith(`${left}-`));
    };

    const selectTrack = (preferredLanguage) => {
        const tracks = getCaptionTracks().filter((track) => track?.baseUrl);
        if (!tracks.length) return null;
        return (
            tracks.find((track) => sameLanguage(track.languageCode, preferredLanguage) || sameLanguage(track.vssId, preferredLanguage)) ||
            tracks.find((track) => track.kind !== 'asr') ||
            tracks[0]
        );
    };

    const toJson3Url = (baseUrl) => {
        try {
            const url = new URL(baseUrl, globalThis.location?.href || 'https://www.youtube.com/');
            url.searchParams.set('fmt', 'json3');
            return url.toString();
        } catch {
            const joiner = String(baseUrl || '').includes('?') ? '&' : '?';
            return `${baseUrl}${joiner}fmt=json3`;
        }
    };

    const parseTimedTextEvents = (json) => {
        const payload = typeof json === 'string' ? JSON.parse(json) : json;
        const events = Array.isArray(payload?.events) ? payload.events : [];
        return events
            .map((event) => {
                const startMs = Number(event?.tStartMs);
                if (!Number.isFinite(startMs)) return null;
                const durationMs = Number(event?.dDurationMs);
                const segText = Array.isArray(event?.segs)
                    ? event.segs.map((seg) => seg?.utf8 ?? seg?.text ?? '').join('')
                    : (event?.utf8 ?? event?.text ?? '');
                const text = normalizeCueText(segText);
                if (!text) return null;
                const startTime = startMs / 1000;
                const endTime = startTime + (Number.isFinite(durationMs) && durationMs > 0 ? durationMs / 1000 : 0);
                return { startTime, endTime, text };
            })
            .filter(Boolean)
            .sort((a, b) => a.startTime - b.startTime);
    };

    const setCuesForVideo = (videoId, cues, meta = {}) => {
        if (!videoId || !Array.isArray(cues)) return [];
        const clean = cues
            .map((cue) => ({
                startTime: Number(cue?.startTime),
                endTime: Number(cue?.endTime),
                text: normalizeCueText(cue?.text)
            }))
            .filter((cue) => Number.isFinite(cue.startTime) && cue.text)
            .sort((a, b) => a.startTime - b.startTime);
        cache.set(videoId, { cues: clean, fetchedAt: Date.now(), failed: false, ...meta });
        return clean;
    };

    const getCacheEntry = (videoId) => {
        const entry = cache.get(videoId || '');
        if (!entry) return null;
        if (entry.fetchedAt && Date.now() - entry.fetchedAt > CACHE_TTL_MS) {
            cache.delete(videoId);
            return null;
        }
        return entry;
    };

    const getCachedCues = (videoId) => getCacheEntry(videoId)?.cues || [];

    const getCuesForWindow = (startTime, endTime, options = {}) => {
        const videoId = options.videoId || getVideoId(options.video);
        const from = Number(startTime);
        const to = Number(endTime);
        if (!Number.isFinite(from) || !Number.isFinite(to)) return [];
        return getCachedCues(videoId).filter((cue) => cue.startTime >= from && cue.startTime <= to);
    };

    const ensureCuesForVideo = async (video, options = {}) => {
        const videoId = options.videoId || getVideoId(video);
        if (!videoId) return [];
        const current = getCacheEntry(videoId);
        if (current?.cues?.length) return current.cues;
        if (current?.pending) return current.pending;
        if (current?.failed && Date.now() - current.fetchedAt < 60 * 1000) return [];

        const preferredLanguage = options.language || options.track?.language || options.track?.srclang || '';
        const selected = options.url ? { baseUrl: options.url } : selectTrack(preferredLanguage);
        if (!selected?.baseUrl || typeof fetch !== 'function') {
            cache.set(videoId, { cues: [], fetchedAt: Date.now(), failed: true });
            return [];
        }

        const url = toJson3Url(selected.baseUrl);
        const pending = fetch(url, { credentials: 'include' })
            .then((response) => {
                if (!response?.ok) throw new Error(`timedtext ${response?.status || 'failed'}`);
                return response.json();
            })
            .then((json) => setCuesForVideo(videoId, parseTimedTextEvents(json), { url }))
            .catch(() => {
                cache.set(videoId, { cues: [], fetchedAt: Date.now(), failed: true, url });
                return [];
            });
        cache.set(videoId, { cues: [], fetchedAt: Date.now(), pending, url });
        return pending;
    };

    youtubeSubtitles.timedtextSource = {
        parseTimedTextEvents,
        getCuesForWindow,
        getCachedCues,
        setCuesForVideo,
        ensureCuesForVideo,
        getVideoId,
        clearCache(videoId) {
            if (videoId) cache.delete(videoId);
            else cache.clear();
        },
        _cache: cache
    };
})();
