/**
 * @browsez/media-detector
 * Media stream detection, candidate scoring, and video element validation.
 */

const HLS_RE = /\.m3u8(?:[?#/&;]|$)|mpegurl/;
const DASH_RE = /\.mpd(?:[?#&;]|$)/;
const VIDEO_RE =
  /\.(?:mp4|m4v|mov|webm)(?:[?#/&;]|$)|videoplayback|mime=video|mime_type=video|video_mp4|playwm|play_addr/;

/**
 * Classifies a URL as an HLS/DASH manifest or a direct video stream.
 * DASH requires a real `.mpd` path segment (a bare "dash" substring matched
 * URLs such as /dashboard and outranked real streams).
 *
 * @param {string} [url='']
 * @param {string} [type=''] webRequest resource type, if known
 * @returns {'hls'|'dash'|'video'|''}
 */
export function getMediaKind(url = '', type = '') {
  const lower = String(url || '').toLowerCase();
  if (!lower || lower.startsWith('blob:') || lower.startsWith('data:')) return '';
  if (HLS_RE.test(lower)) return 'hls';
  if (DASH_RE.test(lower)) return 'dash';
  if (VIDEO_RE.test(lower) || type === 'media') return 'video';
  return '';
}

/**
 * Computes a quality/priority score for a media candidate stream.
 *
 * @param {object} candidate
 * @param {string} [candidate.url]
 * @param {string} [candidate.kind]
 * @returns {number}
 */
export function scoreMediaCandidate(candidate) {
  const url = (candidate?.url || '').toLowerCase();
  let score = 0;
  if (candidate?.kind === 'hls') score += 100;
  if (candidate?.kind === 'dash') score += 95;
  if (candidate?.kind === 'video') score += 55;
  if (url.includes('master')) score += 16;
  if (url.includes('index')) score += 12;
  if (url.includes('playlist')) score += 10;
  if (url.includes('manifest')) score += 10;
  if (url.includes('m3u8')) score += 8;
  if (DASH_RE.test(url)) score += 8;
  if (url.includes('audio')) score -= 18;
  if (url.includes('subtitle') || url.includes('caption')) score -= 25;
  if (url.startsWith('blob:') || url.startsWith('data:')) score -= 100;
  return score;
}

/**
 * Picks the highest-scoring valid media candidate from a list.
 *
 * @param {Array<object>} [candidates=[]]
 * @returns {object|null}
 */
export function pickBestMediaCandidate(candidates = []) {
  if (!Array.isArray(candidates)) return null;
  return (
    candidates
      .filter((candidate) => candidate?.url && candidate?.kind)
      .filter(
        (candidate) =>
          !candidate.url.startsWith('blob:') &&
          !candidate.url.startsWith('data:')
      )
      .sort(
        (a, b) =>
          scoreMediaCandidate(b) - scoreMediaCandidate(a) ||
          (b.time || 0) - (a.time || 0)
      )[0] || null
  );
}

/**
 * Validates whether an element is an active/playable HTMLVideoElement.
 *
 * @param {any} videoEl
 * @returns {boolean}
 */
export function isValidVideoElement(videoEl) {
  if (!videoEl || typeof videoEl !== 'object') return false;

  const isVideoTag =
    (typeof HTMLVideoElement !== 'undefined' && videoEl instanceof HTMLVideoElement) ||
    videoEl.tagName?.toLowerCase?.() === 'video';
  if (!isVideoTag) return false;

  if (videoEl.isConnected === false) return false;

  const hasValidDuration = Number.isFinite(videoEl.duration) && videoEl.duration > 0;
  const isPlayingOrProgressing = Boolean(videoEl.currentTime > 0 && !videoEl.paused);
  const hasReadyData = typeof videoEl.readyState === 'number' && videoEl.readyState >= 2;
  const hasSource = Boolean(videoEl.currentSrc || videoEl.src);

  return hasValidDuration || isPlayingOrProgressing || hasReadyData || hasSource;
}

/**
 * Tests whether point (x, y) falls inside a client bounding rectangle.
 *
 * @param {number} x
 * @param {number} y
 * @param {DOMRect|object} rect
 * @returns {boolean}
 */
export function isPointInsideRect(x, y, rect) {
  if (!rect || typeof rect !== 'object') return false;
  return (
    x >= rect.left &&
    x <= rect.right &&
    y >= rect.top &&
    y <= rect.bottom
  );
}

/**
 * Finds the primary anchor element for a YouTube thumbnail or video card.
 *
 * @param {Element|any} element
 * @returns {Element|null}
 */
export function getYoutubeThumbnailAnchor(element) {
  if (!element || typeof element !== 'object' || element.isConnected === false) return null;
  if (typeof element.matches === 'function' && element.matches('a.ytp-videowall-still, a#thumbnail, ytd-thumbnail')) {
    return element;
  }
  if (typeof element.querySelector === 'function') {
    return (
      element.querySelector(
        'a#thumbnail, ytd-thumbnail, a.ytp-videowall-still, a[href*="/watch?v="] img, a[href*="/shorts/"] img'
      ) || null
    );
  }
  return null;
}

/**
 * Finds a video or YouTube thumbnail element under the cursor coordinates (x, y).
 *
 * @param {number} x
 * @param {number} y
 * @param {object} [options={}]
 * @param {number} [options.minSize=50]
 * @param {any} [options.doc]
 * @returns {Element|null}
 */
export function findHoveredMediaElement(x, y, options = {}) {
  const minSize = options.minSize || 50;
  const doc = options.doc || (typeof document !== 'undefined' ? document : null);
  if (!doc || x < 0 || y < 0) return null;

  if (typeof doc.elementFromPoint === 'function') {
    const el = doc.elementFromPoint(x, y);
    if (el) {
      const ytLink = el.closest?.('a[href*="/watch?v="], a[href*="/shorts/"], a.ytp-videowall-still[href]');
      if (ytLink) {
        const card = ytLink.closest?.(
          'ytd-compact-video-renderer, ytd-video-renderer, ytd-rich-item-renderer, ytd-grid-video-renderer, ytd-reel-item-renderer, ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2, ytd-playlist-panel-video-renderer, ytd-thumbnail'
        ) || ytLink;
        if (card) return card;
      }
    }
  }

  const videos = typeof doc.querySelectorAll === 'function' ? doc.querySelectorAll('video') : [];
  for (let i = 0; i < videos.length; i++) {
    const video = videos[i];
    if (!video.isConnected) continue;
    const rect = video.getBoundingClientRect?.();
    if (!rect || rect.width < minSize || rect.height < minSize) continue;
    if (isPointInsideRect(x, y, rect)) {
      return video;
    }
  }

  return null;
}

/**
 * Calculates absolute coordinates to place an overlay over a media element.
 *
 * @param {DOMRect|object} targetRect
 * @param {number} [overlayWidth=56]
 * @param {number} [overlayHeight=32]
 * @param {object} [options={}]
 * @param {number} [options.offsetY=8]
 * @param {boolean} [options.includeScroll=true]
 * @param {number} [options.scrollX=0]
 * @param {number} [options.scrollY=0]
 * @returns {{ top: number, left: number }}
 */
export function calculateAnchorPosition(targetRect, overlayWidth = 56, overlayHeight = 32, options = {}) {
  if (!targetRect) return { top: 0, left: 0 };
  const offsetY = options.offsetY ?? 8;
  const scrollX = options.includeScroll !== false
    ? (options.scrollX ?? (typeof window !== 'undefined' ? window.scrollX : 0))
    : 0;
  const scrollY = options.includeScroll !== false
    ? (options.scrollY ?? (typeof window !== 'undefined' ? window.scrollY : 0))
    : 0;

  const top = targetRect.top + offsetY + scrollY;
  const left = targetRect.left + (targetRect.width / 2) - (overlayWidth / 2) + scrollX;

  return {
    top: Math.round(top),
    left: Math.round(left)
  };
}

