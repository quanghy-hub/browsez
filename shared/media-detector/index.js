/**
 * @browsez/media-detector
 * Media stream detection, candidate scoring, and video element validation.
 */

const HLS_RE = /\.m3u8(?:[?#/&;]|$)|mpegurl/;
const DASH_RE = /\.mpd(?:[?#&;]|$)/;
const VIDEO_RE =
  /\.(?:mp4|m4v|mov|webm)(?:[?#/&;]|$)|videoplayback|mime=video|mime_type=video|video_mp4|playwm|play_addr/;

// Query keys whose values structurally describe the resource itself (as
// opposed to unrelated tracking/title params that merely mention a keyword).
const STRUCTURAL_PARAM_KEYS = new Set([
  "mime",
  "mime_type",
  "type",
  "format",
  "file",
  "filename",
  "url",
  "path",
  "source",
  "src",
  "stream",
  "manifest",
  "playlist",
  "audio",
  "track",
  "subtitle",
  "caption",
]);

function structuralParts(rawUrl) {
  const lower = String(rawUrl || "").toLowerCase();
  if (!lower) return { pathname: "", structural: "", lower };
  try {
    const parsed = new URL(lower);
    const pathname = parsed.pathname || "";
    const parts = [];
    parsed.searchParams?.forEach?.((value, key) => {
      const k = String(key).toLowerCase();
      if (STRUCTURAL_PARAM_KEYS.has(k)) {
        parts.push(`${k}=${String(value).toLowerCase()}`);
      }
    });
    return { pathname, structural: parts.join(" "), lower, parsed };
  } catch {
    // Non-URL strings (unit-test fixtures): fall back to path-like prefix.
    const pathname = lower.split(/[?#]/)[0];
    return { pathname, structural: pathname, lower };
  }
}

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
  const { pathname, structural } = structuralParts(lower);
  // Match against pathname + structurally relevant params, not arbitrary
  // query text (e.g. ?title=clip.m3u8 or ?next=master.m3u8).
  const haystack = `${pathname} ${structural}`;
  if (HLS_RE.test(haystack) || HLS_RE.test(pathname)) return 'hls';
  if (DASH_RE.test(haystack) || DASH_RE.test(pathname)) return 'dash';
  if (VIDEO_RE.test(haystack) || VIDEO_RE.test(pathname) || VIDEO_RE.test(structural) || type === 'media') return 'video';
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
  const { pathname, structural } = structuralParts(url);
  const text = `${pathname} ${structural}`;
  let score = 0;
  if (candidate?.kind === 'hls') score += 100;
  if (candidate?.kind === 'dash') score += 95;
  if (candidate?.kind === 'video') score += 55;
  const isAudioMaster = /audio[-_]master/.test(pathname);
  if (text.includes('master')) score += 16;
  if (pathname.includes('index')) score += 12;
  if (text.includes('playlist')) score += 10;
  if (text.includes('manifest')) score += 10;
  if (pathname.includes('m3u8') || structural.includes('m3u8')) score += 8;
  if (DASH_RE.test(pathname)) score += 8;
  // An "audio-master" playlist is a master playlist, not an audio-only
  // rendition: do not penalize it just for containing the word "audio".
  if (!isAudioMaster && text.includes('audio')) score -= 18;
  if (text.includes('subtitle') || text.includes('caption')) score -= 25;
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
      .filter(
        (candidate) =>
          typeof candidate?.url === 'string' &&
          Boolean(candidate?.url) &&
          candidate?.kind
      )
      .filter((candidate) => {
        const lower = candidate.url.toLowerCase();
        return !lower.startsWith('blob:') && !lower.startsWith('data:');
      })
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
  // A media error means the element failed to load/play, however good the
  // rest of its state looks.
  if (videoEl.error) return false;

  const hasValidDuration = Number.isFinite(videoEl.duration) && videoEl.duration > 0;
  const isPlayingOrProgressing = Boolean(videoEl.currentTime > 0 && !videoEl.paused);
  const hasReadyData = typeof videoEl.readyState === 'number' && videoEl.readyState >= 2;
  const hasSource = Boolean(videoEl.currentSrc || videoEl.src);

  // Explicitly zero-duration and not ready/playing is unplayable. Fixtures
  // and real elements may omit readyState entirely; only an explicit
  // readyState < 3 (with no playback progress) counts as unplayable, so
  // source/duration-bearing elements without readyState stay valid.
  const explicitlyStalled =
    Number.isFinite(videoEl.duration) &&
    videoEl.duration === 0 &&
    typeof videoEl.readyState === 'number' &&
    videoEl.readyState < 3 &&
    !(videoEl.currentTime > 0);
  if (explicitlyStalled) return false;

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

function resolveThumbnailAnchor(el) {
  if (!el || typeof el !== 'object') return el || null;
  const tag = typeof el.tagName === 'string' ? el.tagName.toLowerCase() : '';
  if ((tag === 'img' || tag === 'ytd-thumbnail') && typeof el.closest === 'function') {
    try {
      const anchor = el.closest('a[href]');
      if (anchor) return anchor;
    } catch {
      // fall through to the element itself
    }
  }
  return el;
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
    return resolveThumbnailAnchor(element);
  }
  if (typeof element.querySelector === 'function') {
    const found = element.querySelector(
      'a#thumbnail, ytd-thumbnail, a.ytp-videowall-still, a[href*="/watch?v="] img, a[href*="/shorts/"] img'
    );
    return found ? resolveThumbnailAnchor(found) : null;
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
  const rawMinSize = options?.minSize ?? 50;
  const minSize = Number.isFinite(rawMinSize) ? rawMinSize : 50;
  const doc = options?.doc || (typeof document !== 'undefined' ? document : null);
  if (!doc || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) return null;

  const matchFromStack = (input) => {
    if (!input) return null;
    const stack = Array.isArray(input)
      ? input
      : typeof input.length === 'number'
        ? Array.from(input)
        : [input];
    for (const el of stack) {
      if (!el || typeof el !== 'object') continue;
      const ytLink = el.closest?.('a[href*="/watch?v="], a[href*="/shorts/"], a.ytp-videowall-still[href]');
      if (ytLink) {
        const card = ytLink.closest?.(
          'ytd-compact-video-renderer, ytd-video-renderer, ytd-rich-item-renderer, ytd-grid-video-renderer, ytd-reel-item-renderer, ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2, ytd-playlist-panel-video-renderer, ytd-thumbnail'
        ) || ytLink;
        if (card) return card;
      }
      const tag = typeof el.tagName === 'string' ? el.tagName.toLowerCase() : '';
      const videoEl = tag === 'video' ? el : el.closest?.('video');
      if (videoEl) {
        // elementsFromPoint is topmost-first: the first qualifying video
        // in the stack is the one actually under the cursor.
        const rect = videoEl.getBoundingClientRect?.();
        if (!rect || (rect.width >= minSize && rect.height >= minSize)) {
          if (!rect || isPointInsideRect(x, y, rect)) return videoEl;
        }
      }
    }
    return null;
  };

  let stack = null;
  if (typeof doc.elementsFromPoint === 'function') {
    try {
      stack = doc.elementsFromPoint(x, y);
    } catch {
      stack = null;
    }
  }
  const fromStack = matchFromStack(stack);
  if (fromStack) return fromStack;

  if (!stack && typeof doc.elementFromPoint === 'function') {
    try {
      const el = doc.elementFromPoint(x, y);
      const fromSingle = matchFromStack(el ? [el] : []);
      if (fromSingle) return fromSingle;
      if (el) {
        const ytLink = el.closest?.('a[href*="/watch?v="], a[href*="/shorts/"], a.ytp-videowall-still[href]');
        if (ytLink) {
          const card = ytLink.closest?.(
            'ytd-compact-video-renderer, ytd-video-renderer, ytd-rich-item-renderer, ytd-grid-video-renderer, ytd-reel-item-renderer, ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2, ytd-playlist-panel-video-renderer, ytd-thumbnail'
          ) || ytLink;
          if (card) return card;
        }
      }
    } catch {
      // fall through to the video scan below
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
