(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});
    videoFloating.media = videoFloating.media || {};

    const getUtils = () => videoFloating.core.utils || {};
    const getRect = (node) =>
        getUtils().getRect
            ? getUtils().getRect(node)
            : node?.getBoundingClientRect?.() || { width: 0, height: 0, left: 0, right: 0, top: 0, bottom: 0 };
    const getViewportIntersection = (rect) =>
        getUtils().getViewportIntersection ? getUtils().getViewportIntersection(rect) : { area: 0, ratio: 0 };
    const getViewportCenterDistance = (rect) => (getUtils().getViewportCenterDistance ? getUtils().getViewportCenterDistance(rect) : 0);
    const getTopVideoAtPoint = (x, y) => (getUtils().getTopVideoAtPoint ? getUtils().getTopVideoAtPoint(x, y) : null);
    const queryAllDeep = (sel) => (getUtils().queryAllDeep ? getUtils().queryAllDeep(sel) : [...document.querySelectorAll(sel)]);
    const getFullscreenEl = () => (getUtils().getFullscreenEl ? getUtils().getFullscreenEl() : document.fullscreenElement || null);

    // Exact / subdomain host checks: substring matching lets music.youtube.com.evil.com bypass as music host.
    const pageHostname = () => (typeof location !== 'undefined' ? location.hostname || '' : '');
    const isExactHost = (host) => pageHostname() === host;
    const isHostOrSubdomain = (host) => {
        const h = pageHostname();
        return h === host || h.endsWith(`.${host}`);
    };
    const isMusicYouTubeHost = () => isExactHost('music.youtube.com');

    const isTopVideoCandidate = (video, rect = getRect(video)) => {
        if (!rect?.width || !rect?.height) return false;
        const points = [
            [rect.left + rect.width / 2, rect.top + rect.height / 2],
            [rect.left + rect.width / 2, rect.top + Math.min(rect.height * 0.35, rect.height - 1)],
            [rect.left + rect.width / 2, rect.top + Math.min(rect.height * 0.65, rect.height - 1)]
        ];
        return points.some(([x, y]) => {
            if (x < 0 || y < 0 || x > (window.innerWidth || 0) || y > (window.innerHeight || 0)) return false;
            return getTopVideoAtPoint(x, y) === video;
        });
    };

    const isVideoActivelyPlaying = (video) => !!(video && !video.paused && !video.ended && video.readyState > 1);

    const MIN_ONSCREEN_RATIO = 0.5;
    const isMostlyInViewport = (video) => getViewportIntersection(getRect(video)).ratio >= MIN_ONSCREEN_RATIO;
    const isPlayingOnScreen = (video) => isVideoActivelyPlaying(video) && isMostlyInViewport(video);

    const getVideoPriority = (video) => {
        const rect = getRect(video);
        const viewport = getViewportIntersection(rect);
        const visibleArea = viewport.area || Math.max(0, rect.width * rect.height);
        const fullscreenEl = getFullscreenEl();
        let score = visibleArea;

        if (isVideoActivelyPlaying(video)) score += 1000000000;
        else if (video?.paused === false) score += 500000000;
        if (video === document.pictureInPictureElement) score += 900000000;
        if (fullscreenEl && (fullscreenEl === video || fullscreenEl.contains?.(video))) score += 900000000;
        if (isTopVideoCandidate(video, rect)) score += 120000000;
        score += viewport.ratio * 80000000;
        if (video?.currentTime > 0) score += 10000000;
        if (video?.readyState > 0) score += video.readyState * 1000000;
        score -= getViewportCenterDistance(rect) * 1000;
        return score;
    };

    // Each priority costs three hit tests plus layout reads, so score every video once, then sort.
    const sortByPriority = (videos) =>
        videos
            .map((video) => ({ video, score: getVideoPriority(video) }))
            .sort((left, right) => right.score - left.score)
            .map((entry) => entry.video);

    const getFullscreenMedia = () => {
        const fs = getFullscreenEl();
        if (!fs) return null;
        if (fs.tagName === 'VIDEO' || fs.tagName === 'AUDIO') return fs;
        return fs.querySelector?.('video, audio') || null;
    };

    const isDetectableVideo = (video) => {
        if (!video || !video.isConnected) return false;
        if (video.tagName === 'AUDIO') return true;
        if (isMusicYouTubeHost()) return true;

        if (video.currentTime > 0 || (Number.isFinite(video.duration) && video.duration > 0 && !video.paused)) return true;
        if (video.readyState > 0 || (video.videoWidth > 0 && video.videoHeight > 0)) return true;
        if (getVideoSourceCandidate(video)) return true;

        return false;
    };

    const AUTO_SYNC_MIN_VISIBLE_AREA = 42000;
    const AUTO_SYNC_MIN_SHORT_SIDE = 128;
    const AUTO_SYNC_MIN_LONG_SIDE = 220;
    const AUTO_SYNC_REFERENCE_AREA_RATIO = 0.45;
    const AUTO_SYNC_REFERENCE_AREA_FLOOR = 90000;

    const isVideoAutoSyncCandidate = (video, { referenceRect = null } = {}) => {
        if (!isDetectableVideo(video)) return false;
        try {
            const style = window.getComputedStyle(video);
            if (style.display === 'none' || style.visibility === 'hidden') return false;
        } catch {
            /* ignore */
        }

        const rect = getRect(video);
        const elementArea = Math.max(0, rect.width * rect.height);
        const viewport = getViewportIntersection(rect);
        const visibleArea = viewport.area || (viewport.ratio > 0 ? elementArea : 0);
        const shortSide = Math.min(rect.width, rect.height);
        const longSide = Math.max(rect.width, rect.height);
        if (visibleArea < AUTO_SYNC_MIN_VISIBLE_AREA || shortSide < AUTO_SYNC_MIN_SHORT_SIDE || longSide < AUTO_SYNC_MIN_LONG_SIDE)
            return false;

        const referenceArea = referenceRect?.width && referenceRect?.height ? Math.max(0, referenceRect.width * referenceRect.height) : 0;
        if (referenceArea && visibleArea < AUTO_SYNC_REFERENCE_AREA_FLOOR && visibleArea < referenceArea * AUTO_SYNC_REFERENCE_AREA_RATIO) {
            return false;
        }

        return true;
    };

    const isValidMediaUrl = (url) => {
        if (!url || typeof url !== 'string') return false;
        const clean = url.trim();
        if (!clean || clean === 'about:blank' || clean === 'true' || clean === 'false' || clean === 'null' || clean === 'undefined')
            return false;
        if (typeof location !== 'undefined' && clean === location.href) return false;
        if (/^(https?:|\/\/|blob:|data:video\/|\/|\.\/|\.\.\/)/i.test(clean)) return true;
        if (/\.(mp4|m3u8|webm|mov|m4v|ogg|mp3)(\?|#|$)/i.test(clean)) return true;
        return false;
    };

    const getVideoSourceCandidate = (video) => {
        const source = video?.querySelector?.(
            'source[src], source[data-source], source[data-src], source[data-video-src], source[data-url], source[data-file], source[data-hls], source[data-mp4]'
        );
        const raw =
            video?.currentSrc ||
            video?.srcObject ||
            (video?.src && (typeof location === 'undefined' || (video.src !== location.href && video.src !== 'about:blank'))
                ? video.src
                : '') ||
            video?.getAttribute?.('src') ||
            video?.dataset?.source ||
            video?.dataset?.src ||
            video?.dataset?.videoSrc ||
            video?.dataset?.url ||
            video?.dataset?.file ||
            video?.dataset?.hls ||
            video?.dataset?.mp4 ||
            video?.dataset?.original ||
            video?.getAttribute?.('data-source') ||
            video?.getAttribute?.('data-src') ||
            video?.getAttribute?.('data-video-src') ||
            video?.getAttribute?.('data-url') ||
            video?.getAttribute?.('data-file') ||
            video?.getAttribute?.('data-hls') ||
            video?.getAttribute?.('data-mp4') ||
            video?.getAttribute?.('data-original') ||
            source?.src ||
            source?.getAttribute?.('src') ||
            source?.dataset?.source ||
            source?.dataset?.src ||
            source?.dataset?.videoSrc ||
            source?.dataset?.url ||
            source?.dataset?.file ||
            source?.dataset?.hls ||
            source?.dataset?.mp4 ||
            source?.getAttribute?.('data-source') ||
            source?.getAttribute?.('data-src') ||
            source?.getAttribute?.('data-video-src') ||
            source?.getAttribute?.('data-url') ||
            source?.getAttribute?.('data-file') ||
            source?.getAttribute?.('data-hls') ||
            source?.getAttribute?.('data-mp4') ||
            '';
        if (typeof raw === 'string') {
            const clean = raw.trim();
            return isValidMediaUrl(clean) ? clean : '';
        }
        return '';
    };

    const collectDirectVideos = () => {
        const unique = new Set();
        const isTikTokPage = isHostOrSubdomain('tiktok.com');
        const isYouTubePage = isHostOrSubdomain('youtube.com') || isHostOrSubdomain('youtube-nocookie.com');
        const isYtMusicPage = isMusicYouTubeHost();
        // Hoisted once before the loop, guarded: utils may be absent, and the wrapper does not change mid-scan.
        const wrapperHasVideo = (() => {
            try {
                return !!getUtils().$?.('fvp-wrapper')?.querySelector?.('video');
            } catch {
                return false;
            }
        })();
        for (const video of queryAllDeep('video, audio')) {
            if (!video?.isConnected || video.closest('#fvp-wrapper')) continue;

            if (!isDetectableVideo(video)) continue;

            const isTikTok = isTikTokPage;

            try {
                const style = window.getComputedStyle(video);
                if (style.display === 'none' || style.visibility === 'hidden') continue;
                // A transparent video is hidden, unless it is the one on screen: TikTok paints its video onto
                // a <canvas> and keeps the real <video> at opacity:0, also while the user has it paused.
                if (style.opacity === '0' && !(isTikTok ? isMostlyInViewport(video) : isPlayingOnScreen(video))) continue;
            } catch {
                /* ignore */
            }

            if (isTikTok) {
                const hasValidTikTokSource =
                    (video.src && video.src.startsWith('blob:')) ||
                    (video.currentSrc && video.currentSrc.startsWith('blob:')) ||
                    video.readyState > 0 ||
                    video.currentTime > 0 ||
                    !video.paused;
                if (!hasValidTikTokSource) continue;
                // The feed keeps the neighbouring videos preloaded and parked just outside the viewport:
                // not what the user watches, so floating one of them shows the wrong clip.
                if (!isMostlyInViewport(video)) continue;
            }

            const isYouTube = isYouTubePage;
            if (isYouTube) {
                const isMainPlayer = video.classList?.contains?.('html5-main-video') || video.closest?.('#movie_player');
                if (!isMainPlayer) continue;
                if (wrapperHasVideo) continue;
            }

            const isAudio = video.tagName === 'AUDIO';
            const isYtMusic = isYtMusicPage;
            const rect = getRect(video);
            const sourceCandidate = getVideoSourceCandidate(video);
            const hasMediaSource = Boolean(sourceCandidate);
            const hasPlaybackState =
                (Number.isFinite(video.duration) && video.duration > 0) ||
                video.readyState > 0 ||
                video.currentTime > 0 ||
                !video.paused ||
                (video.videoWidth > 0 && video.videoHeight > 0);

            const w = Math.max(video.offsetWidth || 0, rect.width || 0);
            const h = Math.max(video.offsetHeight || 0, rect.height || 0);
            if (w > 0 && h > 0 && (w < 20 || h < 20)) continue;

            if (!isAudio && !isYtMusic) {
                if (!hasMediaSource && !hasPlaybackState) continue;
            }

            unique.add(video);
        }

        return [...unique];
    };

    const getDirectVideoSequence = () => collectDirectVideos();
    const getDirectVideos = () => sortByPriority(collectDirectVideos());

    const getOverlapRatio = (firstRect, secondRect) => {
        const left = Math.max(firstRect.left, secondRect.left);
        const right = Math.min(firstRect.right, secondRect.right);
        const top = Math.max(firstRect.top, secondRect.top);
        const bottom = Math.min(firstRect.bottom, secondRect.bottom);
        const width = Math.max(0, right - left);
        const height = Math.max(0, bottom - top);
        const overlapArea = width * height;
        const baseArea = Math.max(1, firstRect.width * firstRect.height);
        return overlapArea / baseArea;
    };

    const isVisibleIframe = (iframe) => {
        if (!iframe?.isConnected || iframe.closest('#fvp-wrapper')) return false;
        try {
            const style = window.getComputedStyle(iframe);
            if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
        } catch {
            /* ignore */
        }
        const rect = getRect(iframe);
        const w = Math.max(iframe.offsetWidth || 0, rect.width || 0);
        const h = Math.max(iframe.offsetHeight || 0, rect.height || 0);
        if (w > 0 && h > 0 && (w < 32 || h < 32)) return false;
        const attrW = parseInt(iframe.getAttribute('width') || '0', 10);
        const attrH = parseInt(iframe.getAttribute('height') || '0', 10);
        if (attrW > 0 && attrH > 0 && (attrW < 32 || attrH < 32)) return false;
        return true;
    };

    const getIframeSrc = (iframe) => {
        const raw = iframe?.src || iframe?.getAttribute?.('src') || '';
        if (!raw) return '';
        try {
            return new URL(raw, location.href).href;
        } catch {
            return raw;
        }
    };

    const isRedundantIframeCandidate = (iframe, directVideos = getDirectVideoSequence()) => {
        if (!iframe?.isConnected || !directVideos.length) return false;

        let host = '';
        try {
            host = new URL(getIframeSrc(iframe)).hostname;
        } catch {
            /* ignore */
        }

        const iframeRect = getRect(iframe);
        if (!iframeRect.width || !iframeRect.height) return true;

        return directVideos.some((video) => {
            const videoRect = getRect(video);
            if (!videoRect.width || !videoRect.height) return false;

            const samePlatform =
                (/youtube\.com|youtu\.be|youtube-nocookie\.com/i.test(host) && /(^|\.)youtube\.com$/i.test(location.hostname)) ||
                (/redditmedia\.com|v\.redd\.it|reddit\.com/i.test(host) && /(^|\.)reddit\.com$/i.test(location.hostname));

            return samePlatform && getOverlapRatio(iframeRect, videoRect) >= 0.6;
        });
    };

    const isLikelyVideoIframe = (iframe) => {
        if (!isVisibleIframe(iframe)) return false;
        const src = getIframeSrc(iframe);
        if (!src || src === 'about:blank') return false;
        const attrs = [
            src,
            iframe.title || '',
            iframe.getAttribute?.('aria-label') || '',
            iframe.getAttribute?.('name') || '',
            iframe.id || '',
            iframe.className || ''
        ].join(' ');
        return videoFloating.VIDEO_IFRAME_PATTERN.test(attrs);
    };

    // `directVideos` only feeds the overlap test, so callers pass the list they already have.
    const getTrackedIframeEntries = (map, directVideos = getDirectVideoSequence()) =>
        [...map.entries()].filter(
            ([iframe, count]) =>
                !!iframe?.isConnected &&
                typeof count === 'number' &&
                count >= 0 &&
                isLikelyVideoIframe(iframe) &&
                !isRedundantIframeCandidate(iframe, directVideos)
        );

    // Player-looking iframes whose agent never reported (no referrer, or no content script there).
    const getUntrackedVideoIframes = (excluded, directVideos = getDirectVideoSequence()) =>
        queryAllDeep('iframe').filter(
            (iframe) => !excluded.has(iframe) && isLikelyVideoIframe(iframe) && !isRedundantIframeCandidate(iframe, directVideos)
        );

    videoFloating.media.detector = {
        isDetectableVideo,
        getVideoSourceCandidate,
        getDirectVideoSequence,
        getDirectVideos,
        getFullscreenMedia,
        isVisibleIframe,
        getIframeSrc,
        isLikelyVideoIframe,
        isRedundantIframeCandidate,
        getTrackedIframeEntries,
        getUntrackedVideoIframes,
        isVideoActivelyPlaying,
        isVideoAutoSyncCandidate
    };
})();
