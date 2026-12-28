(() => {
    const ext = globalThis.GestureExtension;
    const youtubeSubtitles = (ext.youtubeSubtitles = ext.youtubeSubtitles || {});

    const cache = new Map();
    const CACHE_TTL_MS = 30 * 60 * 1000;
    const MAX_CACHE_ENTRIES = 24;
    // Lỗi tải chỉ giữ 5 giây: không dồn request khi lỗi lặp lại, nhưng đủ ngắn để
    // thử lại gần như ngay khi player phát URL timedtext mới.
    const FAILED_RETRY_MS = 5 * 1000;
    // Response OK nhưng rỗng (thiếu pot/chưa sẵn sàng) không được đóng băng cả TTL:
    // sau cửa sổ này thì thử lại, và URL mới luôn thử lại ngay.
    const EMPTY_RETRY_MS = 30 * 1000;
    const FETCH_TIMEOUT_MS = 8 * 1000;
    // Track gốc ứng viên (khi track đang hiện bằng ngôn ngữ đích) chờ ngắn hơn fetch chính:
    // thử tuần tự nhiều candidate mà mỗi cái treo 8s sẽ chặn đường tải chính quá lâu.
    const CANDIDATE_FETCH_TIMEOUT_MS = 2500;
    const MAX_OWN_REQUEST_URLS = 64;
    // Per-entry cue cap for live merges: stop appending past this many cues per track
    // entry so an endless stream (or ASR re-splits at fresh startTimes) cannot grow the
    // cache without bound within the TTL. Updates to existing startTimes still apply.
    const MAX_CUES_PER_ENTRY = 5000;

    // URL fetch do chính requestCues phát ra: resource timing cũng báo chúng, nhưng đó không
    // phải URL player gọi — record lại sẽ ghi đè captured track/cú pháp cache (reload storm).
    const ownRequestUrls = new Set();
    const rememberOwnRequestUrl = (url) => {
        ownRequestUrls.add(String(url));
        while (ownRequestUrls.size > MAX_OWN_REQUEST_URLS) ownRequestUrls.delete(ownRequestUrls.keys().next().value);
    };

    // Signal chung cho mọi load đang bay: clearCache/setAvoidLanguage huỷ hết để candidate
    // fetch treo không giữ đường tải mãi sau khi cache đã bị vô hiệu.
    const createLoadController = () => (typeof AbortController === 'function' ? new AbortController() : null);
    let loadController = createLoadController();
    const invalidatePendingLoads = () => {
        loadController?.abort();
        loadController = createLoadController();
    };

    // Effective end (cue 0 thời lượng giữ tới cue kế tiếp có start lớn hơn) tính một lần lúc ingest,
    // để getCueAt không quét tới lui mỗi frame. WeakMap theo object cue: không đổi hình dạng cue.
    const effectiveEndByCue = new WeakMap();
    const annotateEffectiveEnds = (cues) => {
        let nextGreaterStart = Infinity;
        let right = cues.length - 1;
        while (right >= 0) {
            let left = right;
            while (left > 0 && cues[left - 1].startTime === cues[right].startTime) left -= 1;
            for (let index = left; index <= right; index += 1) {
                const cue = cues[index];
                effectiveEndByCue.set(cue, cue.endTime > cue.startTime ? cue.endTime : nextGreaterStart);
            }
            nextGreaterStart = cues[right].startTime;
            right = left - 1;
        }
        return cues;
    };

    // SPA chạy lâu: giới hạn số video trong map, đuổi entry cũ nhất theo thứ tự ghi.
    const remember = (map, key, value) => {
        if (map.has(key)) map.delete(key);
        map.set(key, value);
        while (map.size > MAX_CACHE_ENTRIES) {
            map.delete(map.keys().next().value);
        }
        return value;
    };

    // videoId -> URL timedtext gần nhất do CHÍNH player gọi. URL này mang pot token;
    // URL tự dựng từ baseUrl của caption track không có pot nên body trả về rỗng.
    const captured = new Map();
    const captureListeners = new Set();
    let captureObserver = null;
    let captureStarted = false;

    const normalizeCueText = (text) =>
        String(text || '')
            .replace(/\s+/g, ' ')
            .trim();

    const baseLang = (lang) =>
        String(lang || '')
            .toLowerCase()
            .split(/[-_]/)[0];

    // Ngôn ngữ đích của dịch: track phụ đề đang hiện đã bằng ngôn ngữ này (vd. video có audio lồng tiếng Việt, player
    // chọn track Việt) thì không có gì để dịch, nên lấy track gốc thay thế (xem ORIGINAL_TRACK_CANDIDATES).
    let avoidLanguage = '';
    const ORIGINAL_TRACK_CANDIDATES = [
        { lang: 'en', kind: '' },
        { lang: 'en', kind: 'asr' }
    ];

    const getVideoId = (video) => {
        let urlVideoId;
        try {
            urlVideoId =
                new URL(globalThis.location?.href || 'https://www.youtube.com/', 'https://www.youtube.com/').searchParams.get('v') || '';
        } catch {
            urlVideoId = '';
        }
        const candidates = [urlVideoId, video?.dataset?.videoId, video?.getAttribute?.('data-video-id')];
        return candidates.map((value) => String(value || '').trim()).find(Boolean) || '';
    };

    const readTimedTextUrl = (rawUrl) => {
        try {
            const url = new URL(rawUrl, globalThis.location?.href || 'https://www.youtube.com/');
            // Chỉ https + hostname youtube.com (hoặc subdomain) + đúng pathname /api/timedtext mới được
            // ghi nhận/fetch credentialed: http:// hoặc host/path giả mạo bị loại bỏ.
            const hostname = url.hostname.toLowerCase();
            if (url.protocol !== 'https:' || !(hostname === 'youtube.com' || hostname.endsWith('.youtube.com')) || url.pathname !== '/api/timedtext') {
                return null;
            }
            const params = url.searchParams;
            return {
                videoId: String(params.get('v') || '').trim(),
                url: url.toString(),
                lang: params.get('lang') || '',
                kind: params.get('kind') || '',
                tlang: params.get('tlang') || ''
            };
        } catch {
            return null;
        }
    };

    const isLiveOrSegmentUrl = (rawUrl) => {
        try {
            const params = new URL(rawUrl, globalThis.location?.href || 'https://www.youtube.com/').searchParams;
            return params.get('live') === '1' || params.has('sq') || params.has('seq');
        } catch {
            return false;
        }
    };

    // Định danh track: đổi CC sang ngôn ngữ/kind khác là một transcript khác, phải tải lại.
    const trackKeyOf = (track) => [track.lang, track.kind, track.tlang].join('|');

    // Cùng URL (chữ ký không phụ thuộc lang) nhưng sang track khác; bỏ tlang để lấy đúng track gốc.
    const toTrackUrl = (rawUrl, { lang, kind }) => {
        try {
            const url = new URL(rawUrl, globalThis.location?.href || 'https://www.youtube.com/');
            url.searchParams.set('fmt', 'json3');
            url.searchParams.set('lang', lang);
            url.searchParams.delete('tlang');
            // Bỏ tham số segment live: giữ nguyên sq/seq khiến fetch candidate (không có segment đó)
            // trượt/rỗng, trong khi bản đầy đủ không cần chúng.
            url.searchParams.delete('sq');
            url.searchParams.delete('seq');
            url.searchParams.delete('live');
            if (kind) url.searchParams.set('kind', kind);
            else url.searchParams.delete('kind');
            return url.toString();
        } catch {
            return '';
        }
    };

    const toJson3Url = (rawUrl) => {
        try {
            const url = new URL(rawUrl, globalThis.location?.href || 'https://www.youtube.com/');
            url.searchParams.set('fmt', 'json3');
            return url.toString();
        } catch {
            return '';
        }
    };

    const parseTimedTextEvents = (json) => {
        let payload = json;
        if (typeof json === 'string') {
            try {
                payload = JSON.parse(json);
            } catch {
                return [];
            }
        }
        const events = Array.isArray(payload?.events) ? payload.events : [];
        const parsed = events
            .flatMap((event) => {
                // Không có mốc bắt đầu thì không đặt được cue (Number(null) = 0 sẽ đặt sai chỗ).
                const startMs = event?.tStartMs == null ? NaN : Number(event.tStartMs);
                if (!Number.isFinite(startMs)) return [];
                const durationMs = Number(event?.dDurationMs);
                const eventEndMs = startMs + (Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0);
                if (!Array.isArray(event?.segs)) {
                    const text = normalizeCueText(event?.utf8 ?? event?.text ?? '');
                    return text ? [{ startTime: startMs / 1000, endTime: eventEndMs / 1000, text }] : [];
                }
                // json3 ASR: mỗi seg có tOffsetMs riêng trong event dài (~2s). Gom chữ theo từng mốc
                // offset và tách cue tại mốc đó, nếu không cả cụm từ hiện/đọc sớm ngay từ đầu event.
                const groups = [];
                for (const seg of event.segs) {
                    const raw = seg?.utf8 ?? seg?.text ?? '';
                    if (!normalizeCueText(raw)) {
                        // Seg chỉ toàn khoảng trắng: giữ lại làm dấu nối từ trong group hiện tại
                        // (bỏ hẳn sẽ dính chữ: 'Hello'+'world'); chưa có group (event đệm '\n') thì bỏ.
                        const current = groups[groups.length - 1];
                        if (current) current.rawText += String(raw);
                        continue;
                    }
                    const offsetMs = seg?.tOffsetMs == null ? NaN : Number(seg.tOffsetMs);
                    const hasOffset = Number.isFinite(offsetMs);
                    const last = groups[groups.length - 1];
                    if (!last || (hasOffset && offsetMs > last.offsetMs)) {
                        groups.push({ offsetMs: hasOffset ? offsetMs : (last?.offsetMs ?? 0), rawText: String(raw) });
                    } else {
                        last.rawText += String(raw);
                    }
                }
                return groups
                    .map((group, index) => {
                        const segStartMs = startMs + group.offsetMs;
                        const next = groups[index + 1];
                        const segEndMs = next ? startMs + next.offsetMs : eventEndMs;
                        return {
                            startTime: segStartMs / 1000,
                            endTime: (segEndMs > segStartMs ? segEndMs : segStartMs) / 1000,
                            text: normalizeCueText(group.rawText)
                        };
                    })
                    .filter((cue) => cue.text);
            })
            .sort((a, b) => a.startTime - b.startTime);
        return annotateEffectiveEnds(parsed);
    };

    // Gộp một segment live mới vào transcript đã có thay vì thay thế: tua lại (DVR) và TTS theo
    // transcript vẫn thấy các segment trước. Trùng startTime thì bản mới (segment sau) thắng.
    const mergeCues = (existing, incoming) => {
        const byStartTime = new Map();
        for (const cue of [...(existing || []), ...(incoming || [])]) {
            const startTime = Number(cue?.startTime);
            const text = normalizeCueText(cue?.text);
            if (!Number.isFinite(startTime) || !text) continue;
            if (!byStartTime.has(startTime) && byStartTime.size >= MAX_CUES_PER_ENTRY) continue;
            byStartTime.set(startTime, { startTime, endTime: Number(cue?.endTime), text });
        }
        const merged = [...byStartTime.values()].sort((a, b) => a.startTime - b.startTime);
        return annotateEffectiveEnds(merged);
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
        annotateEffectiveEnds(clean);
        remember(cache, videoId, { cues: clean, fetchedAt: Date.now(), failed: false, pending: null, ...meta });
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

    const hasCues = (videoId) => getCachedCues(videoId).length > 0;

    // Ngôn ngữ của chữ trong track đang dùng: track dịch tự động (tlang) hiển thị bằng tlang, còn lại là lang của track.
    const getTrackLanguage = (videoId) => {
        const [lang = '', , tlang = ''] = String(getCacheEntry(videoId)?.trackKey || '').split('|');
        return (tlang || lang).toLowerCase();
    };

    const getCuesForWindow = (startTime, endTime, options = {}) => {
        const videoId = options.videoId || getVideoId(options.video);
        const from = Number(startTime);
        const to = Number(endTime);
        if (!Number.isFinite(from) || !Number.isFinite(to)) return [];
        return getCachedCues(videoId).filter((cue) => cue.startTime >= from && cue.startTime <= to);
    };

    // Cue không có thời lượng (endTime = startTime) được giữ đến khi cue kế tiếp bắt đầu.
    // Không có cue kế tiếp thì giữ tới hết video (module không biết độ dài video).
    const getCueEnd = (cues, index) => {
        const cue = cues[index];
        const effectiveEnd = effectiveEndByCue.get(cue);
        if (effectiveEnd !== undefined) return effectiveEnd;
        if (cue.endTime > cue.startTime) return cue.endTime;
        for (let nextIndex = index + 1; nextIndex < cues.length; nextIndex += 1) {
            if (cues[nextIndex].startTime > cue.startTime) return cues[nextIndex].startTime;
        }
        return Infinity;
    };

    // Cue hiển thị tại `time`. Khi nhiều cue chồng nhau (ASR), lấy cue bắt đầu muộn nhất
    // vì đó là dòng mới nhất. Tìm nhị phân cue cuối có startTime <= time rồi đi ngược
    // qua các cue chồng nhau (thường chỉ cần cue đầu tiên chạm được) thay vì quét từ 0.
    const getCueAt = (videoId, time) => {
        const at = Number(time);
        if (!Number.isFinite(at)) return null;
        const cues = getCachedCues(videoId);
        let low = 0;
        let high = cues.length - 1;
        let found = -1;
        while (low <= high) {
            const mid = (low + high) >> 1;
            if (cues[mid].startTime <= at) {
                found = mid;
                low = mid + 1;
            } else {
                high = mid - 1;
            }
        }
        for (let index = found; index >= 0; index -= 1) {
            if (at < getCueEnd(cues, index)) return cues[index];
        }
        return null;
    };

    const notifyCaptureChange = (videoId, track) => {
        for (const listener of [...captureListeners]) {
            try {
                listener(videoId, track);
            } catch {
                // Một listener lỗi không được chặn các listener khác.
            }
        }
    };

    const recordCapturedEntries = (entries) => {
        for (const entry of entries || []) {
            const name = String(entry?.name || '');
            if (!name.includes('/api/timedtext')) continue;
            // Fetch của chính ta (requestCues) cũng là resource: bỏ qua, không ghi đè track player.
            if (ownRequestUrls.has(name)) {
                ownRequestUrls.delete(name);
                continue;
            }
            const parsed = readTimedTextUrl(name);
            if (!parsed?.videoId) continue;
            if (ownRequestUrls.has(parsed.url)) {
                ownRequestUrls.delete(parsed.url);
                continue;
            }
            const { videoId, ...urlParts } = parsed;
            // Buffer buffered:true của observer gửi lại entry đã thấy: bỏ qua để không báo trùng.
            if (captured.get(videoId)?.url === urlParts.url) continue;
            const track = { ...urlParts, capturedAt: Date.now() };
            remember(captured, videoId, track);
            // Đổi track (lang/kind/tlang): bỏ cues cũ để không đóng băng nội dung cũ. Segment live
            // mới của CÙNG track thì giữ cues đã có — ensureCuesForVideo gộp segment mới vào.
            const cached = cache.get(videoId);
            const trackChanged = cached && (cached.sourceKey ?? cached.trackKey) !== trackKeyOf(track);
            if (trackChanged) cache.delete(videoId);
            notifyCaptureChange(videoId, track);
        }
    };

    // Idempotent. Scan buffer một lần vì YouTube hay làm đầy resource timing; observer nhận
    // các entry mới sau đó (kể cả khi buffer đã đầy).
    const startCapture = () => {
        if (captureStarted) return;
        captureStarted = true;
        recordCapturedEntries(globalThis.performance?.getEntriesByType?.('resource'));
        if (typeof PerformanceObserver !== 'function') return;
        try {
            captureObserver = new PerformanceObserver((list) => recordCapturedEntries(list.getEntries()));
            captureObserver.observe({ type: 'resource', buffered: true });
        } catch {
            captureObserver = null;
        }
    };

    const stopCapture = () => {
        captureObserver?.disconnect();
        captureObserver = null;
        captureStarted = false;
    };

    const onCaptureChange = (listener) => {
        if (typeof listener !== 'function') return () => {};
        captureListeners.add(listener);
        return () => {
            captureListeners.delete(listener);
        };
    };

    const getCapturedTrack = (videoId) => captured.get(videoId || '') || null;

    // Tải transcript đầy đủ bằng đúng URL timedtext mà player đã gọi (ép fmt=json3).
    const requestCues = async (url, { timeoutMs = FETCH_TIMEOUT_MS, signal } = {}) => {
        rememberOwnRequestUrl(url);
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = controller && typeof globalThis.setTimeout === 'function' ? globalThis.setTimeout(() => controller.abort(), timeoutMs) : 0;
        const onExternalAbort = () => controller?.abort();
        if (signal && controller) {
            if (signal.aborted) controller.abort();
            else if (typeof signal.addEventListener === 'function') signal.addEventListener('abort', onExternalAbort, { once: true });
        }
        try {
            const response = await fetch(url, {
                credentials: 'include',
                ...(controller ? { signal: controller.signal } : {})
            });
            if (!response?.ok) throw new Error(`timedtext ${response?.status || 'failed'}`);
            if (typeof response.text === 'function') {
                const body = await response.text();
                if (!body || !body.trim()) return [];
                return parseTimedTextEvents(body);
            }
            return parseTimedTextEvents(await response.json());
        } finally {
            if (timer && typeof globalThis.clearTimeout === 'function') globalThis.clearTimeout(timer);
            if (signal && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', onExternalAbort);
        }
    };

    // Track player đang hiện đã bằng ngôn ngữ đích thì thử bỏ tlang (nếu track gốc khác ngôn ngữ đích) rồi mới tới các track gốc; không có track nào có cue thì giữ track đang hiện.
    const loadCues = async (track, url, signal) => {
        const shown = baseLang(track.tlang || track.lang);
        if (avoidLanguage && shown === avoidLanguage) {
            const candidates = [];
            if (track.tlang && baseLang(track.lang) && baseLang(track.lang) !== avoidLanguage) {
                candidates.push({ lang: track.lang, kind: track.kind });
            }
            for (const candidate of ORIGINAL_TRACK_CANDIDATES) {
                if (candidate.lang !== avoidLanguage) candidates.push(candidate);
            }
            for (const candidate of candidates) {
                if (signal?.aborted) throw new Error('timedtext load aborted');
                const candidateUrl = toTrackUrl(track.url, candidate);
                if (!candidateUrl) continue;
                try {
                    const cues = await requestCues(candidateUrl, { timeoutMs: CANDIDATE_FETCH_TIMEOUT_MS, signal });
                    if (cues.length) return { cues, trackKey: [candidate.lang, candidate.kind || '', ''].join('|') };
                } catch (error) {
                    if (signal?.aborted) throw error;
                    console.warn('[gesture-timedtext] original-track candidate failed:', error);
                    // Video không có track này: thử track kế tiếp.
                }
            }
        }
        return { cues: await requestCues(url, { signal }), trackKey: trackKeyOf(track) };
    };

    const ensureCuesForVideo = (video, options = {}) => {
        const videoId = options.videoId || getVideoId(video);
        if (!videoId) return Promise.resolve([]);
        const track = options.url ? readTimedTextUrl(options.url) : captured.get(videoId);
        const url = track ? toJson3Url(track.url) : '';
        const current = getCacheEntry(videoId);
        // Player chưa gọi timedtext: chưa có gì để tải. KHÔNG đặt marker lỗi để capture tới
        // sau dùng được ngay.
        if (!url) return Promise.resolve(current?.cues || []);

        const sourceKey = trackKeyOf(track);
        const segmentChanged = isLiveOrSegmentUrl(url) && !!current?.url && current.url !== url;
        if (!segmentChanged && (current?.sourceKey ?? current?.trackKey) === sourceKey) {
            if (current.pending) return current.pending;
            if (!current.failed) {
                // Thành công nhưng rỗng: chỉ giữ trong EMPTY_RETRY_MS với cùng URL;
                // URL mới (pot mới) hoặc quá cửa sổ thì tải lại thay vì chết cả TTL.
                if (current.cues?.length || (current.url === url && Date.now() - current.fetchedAt < EMPTY_RETRY_MS)) {
                    return Promise.resolve(current.cues || []);
                }
            } else if (current.url === url && Date.now() - current.fetchedAt < FAILED_RETRY_MS) {
                // Cùng URL vừa lỗi: chờ đủ 5 giây mới thử lại. URL mới (player vừa cấp pot mới) thì thử ngay.
                return Promise.resolve([]);
            }
        }

        // Segment live của cùng track: giữ cues cũ trong lúc tải và gộp kết quả vào, không thay thế.
        const previousCues =
            segmentChanged && (current?.sourceKey ?? current?.trackKey) === sourceKey ? [...(current?.cues || [])] : [];
        // sourceKey: track player đang gọi (để biết khi nào đổi track); trackKey: track thật sự đã lấy cue (có thể là track gốc).
        // Keep the previous fetchedAt for live merges: refreshing it on every segment
        // would defeat the 30min TTL forever; only real new cues refresh it (below).
        const entry = {
            cues: previousCues,
            fetchedAt: previousCues.length ? current?.fetchedAt || Date.now() : Date.now(),
            failed: false,
            pending: null,
            trackKey: sourceKey,
            sourceKey,
            url
        };
        remember(cache, videoId, entry);
        entry.pending = loadCues(track, url, loadController?.signal).then(
            ({ cues, trackKey }) => {
                // Trong lúc tải, track đã đổi hoặc cache đã bị xoá: không ghi đè kết quả mới hơn,
                // và không trả cues của track cũ cho caller — trả cues hiện tại (hoặc rỗng).
                if (cache.get(videoId) === entry) {
                    const merged = previousCues.length ? mergeCues(previousCues, cues) : cues;
                    const previousStarts = new Set(previousCues.map((cue) => cue.startTime));
                    const hasNewCues = merged.some((cue) => !previousStarts.has(cue.startTime));
                    Object.assign(entry, {
                        cues: merged,
                        trackKey,
                        fetchedAt: hasNewCues ? Date.now() : entry.fetchedAt,
                        pending: null
                    });
                    return merged;
                }
                return getCachedCues(videoId);
            },
            () => {
                if (cache.get(videoId) === entry) {
                    Object.assign(entry, { cues: previousCues, fetchedAt: Date.now(), failed: true, pending: null });
                    return previousCues;
                }
                return getCachedCues(videoId);
            }
        );
        return entry.pending;
    };

    youtubeSubtitles.timedtextSource = {
        parseTimedTextEvents,
        getCuesForWindow,
        getCueAt,
        getCachedCues,
        hasCues,
        getTrackLanguage,
        // Đổi ngôn ngữ đích thì bỏ cache để chọn lại track (track gốc hay track đang hiện).
        setAvoidLanguage(lang) {
            const next = baseLang(lang);
            if (next === avoidLanguage) return;
            avoidLanguage = next;
            invalidatePendingLoads();
            cache.clear();
        },
        setCuesForVideo,
        ensureCuesForVideo,
        getVideoId,
        startCapture,
        stopCapture,
        onCaptureChange,
        getCapturedTrack,
        clearCache(videoId) {
            invalidatePendingLoads();
            if (videoId) {
                cache.delete(videoId);
            } else {
                cache.clear();
                captured.clear();
            }
        }
    };
})();
