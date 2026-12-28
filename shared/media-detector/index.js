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
  // Common proxy/redirect keys wrapping the real resource URL.
  "video",
  "media",
  "u",
  "link",
  "href",
  "target",
  "f",
]);

// Proxy keys are only trusted when the value itself looks like a URL/path
// (or carries a media extension), so `?u=12345` / `?f=title` ids/titles
// cannot over-fire. Residual limit: a bare proxied id with no path or
// extension is still missed.
const PROXY_PARAM_KEYS = new Set(["video", "media", "u", "link", "href", "target", "f"]);

function looksLikeMediaValue(value) {
  const t = String(value || "").trim();
  return (
    t.startsWith("http://") ||
    t.startsWith("https://") ||
    t.startsWith("//") ||
    t.startsWith("/") ||
    t.startsWith("./") ||
    t.startsWith("../") ||
    t.includes("/") ||
    /\.(?:m3u8|mpd|mp4|m4v|mov|webm)(?:[?#/&;]|$)/.test(t) ||
    t.includes("mpegurl")
  );
}

function pushStructuralParam(key, value, parts) {
  const k = String(key).toLowerCase();
  if (!STRUCTURAL_PARAM_KEYS.has(k)) return;
  const v = String(value).toLowerCase();
  if (PROXY_PARAM_KEYS.has(k) && !looksLikeMediaValue(v)) return;
  parts.push(`${k}=${v}`);
}

function collectParams(params, parts) {
  params?.forEach?.((value, key) => pushStructuralParam(key, value, parts));
}

function safeDecodeComponent(value) {
  const s = String(value);
  try {
    return decodeURIComponent(s.replace(/\+/g, " "));
  } catch {
    return s;
  }
}

// collectParams equivalent for raw query strings, without depending on
// the URLSearchParams free global (some sandboxes inject URL only).
function collectParamsFromQueryString(qs, parts) {
  for (const pair of String(qs || "").split("&")) {
    if (!pair) continue;
    const eq = pair.indexOf("=");
    const rawKey = eq >= 0 ? pair.slice(0, eq) : pair;
    const rawValue = eq >= 0 ? pair.slice(eq + 1) : "";
    pushStructuralParam(safeDecodeComponent(rawKey), safeDecodeComponent(rawValue), parts);
  }
}

// Hash-routed SPAs keep the resource in the fragment: `#/clip.m3u8`,
// `#/play?file=clip.mp4`, `#https://cdn/master.m3u8`. Only routed-looking
// fragments (path/query/url-like) are candidates; plain anchors such as
// `#section-2` are ignored.
function hashParts(hash) {
  const parts = [];
  let path = "";
  const rawFrag = String(hash || "").replace(/^#/, "").replace(/^!/, "");
  if (!rawFrag) return { path, parts };
  // Decode ONE probe copy only for routing decisions (http/path shape).
  // Structural parsing below splits the RAW fragment on ?/&/= first and
  // decodes each key/value (and the path) exactly once, so %26/%3D inside
  // a value stay data instead of becoming fake separators that invent
  // params (e.g. ?title=a%26file%3Dclip.mp4 must not yield a file param).
  const probe = safeDecodeComponent(rawFrag);
  if (!probe) return { path, parts };
  const httpCandidate = /^https?:\/\//.test(rawFrag)
    ? rawFrag
    : /^https?:\/\//.test(probe)
      ? probe
      : null;
  if (httpCandidate) {
    try {
      const inner = new URL(httpCandidate);
      path = inner.pathname || "";
      collectParams(inner.searchParams, parts);
      return { path, parts };
    } catch {
      // fall through to the path/query handling below
    }
  }
  if (rawFrag.startsWith("?")) {
    collectParamsFromQueryString(rawFrag.slice(1), parts);
    return { path, parts };
  }
  const qIndex = rawFrag.indexOf("?");
  const probeQ = probe.indexOf("?");
  const probePath = probeQ >= 0 ? probe.slice(0, probeQ) : probe;
  const isRouted =
    probePath.startsWith("/") ||
    probePath.includes("/") ||
    /\.(?:m3u8|mpd|mp4|m4v|mov|webm)(?:[?#&;]|$)/.test(probePath);
  if (qIndex >= 0 && !isRouted) {
    // Plain anchor with a query (`#section-2?file=clip.mp4`): no
    // media-looking routed structure, so its query params are not
    // media candidates.
    return { path, parts };
  }
  if (qIndex < 0 && rawFrag.includes("=") && !probePath.startsWith("/") && !probePath.includes("/")) {
    // Bare parameter fragment, e.g. `#file=clip.mp4&type=video` (also
    // when a media extension made it look routed above).
    collectParamsFromQueryString(rawFrag, parts);
    return { path, parts };
  }
  path = safeDecodeComponent(qIndex >= 0 ? rawFrag.slice(0, qIndex) : rawFrag.split("#")[0]);
  if (qIndex >= 0) {
    collectParamsFromQueryString(rawFrag.slice(qIndex + 1).split("#")[0], parts);
  } else if (rawFrag.includes("=")) {
    collectParamsFromQueryString(rawFrag, parts);
  }
  return { path, parts };
}

// Bounded parse cache: getMediaKind runs on webRequest events and
// scoreMediaCandidate during sorts, so re-parsing the same URL string is
// wasted work. FIFO eviction keeps memory bounded. Returned objects are
// shared and must be treated as read-only by callers.
const STRUCTURAL_CACHE_LIMIT = 256;
const structuralCache = new Map();

function structuralParts(rawUrl) {
  const lower = String(rawUrl || "").toLowerCase();
  if (!lower) return { pathname: "", structural: "", lower };
  const cached = structuralCache.get(lower);
  if (cached) {
    // Refresh recency so hot URLs survive eviction.
    structuralCache.delete(lower);
    structuralCache.set(lower, cached);
    return cached;
  }
  let result;
  try {
    const parsed = new URL(lower);
    let pathname = parsed.pathname || "";
    const parts = [];
    collectParams(parsed.searchParams, parts);
    const routed = hashParts(parsed.hash);
    if (routed.path) pathname += routed.path;
    parts.push(...routed.parts);
    // Join with "&" (a regex terminator) -- not a space -- so a media
    // extension in a non-final param is still terminated:
    // `?file=clip.mp4&type=video` and proxied
    // `?url=https://cdn/master.m3u8&format=hls` must detect.
    result = { pathname, structural: parts.join("&"), lower, parsed };
  } catch {
    // Non-URL strings (unit-test fixtures): fall back to path-like prefix,
    // but still harvest structural params from query and hash fragment.
    const pathname = lower.split(/[?#]/)[0];
    const parts = [];
    const qIndex = lower.indexOf("?");
    if (qIndex >= 0) {
      collectParamsFromQueryString(lower.slice(qIndex + 1).split("#")[0], parts);
    }
    const hIndex = lower.indexOf("#");
    if (hIndex >= 0) parts.push(...hashParts(lower.slice(hIndex)).parts);
    result = { pathname, structural: parts.length ? `${pathname}&${parts.join("&")}` : pathname, lower };
  }
  if (structuralCache.size >= STRUCTURAL_CACHE_LIMIT) {
    const oldest = structuralCache.keys().next().value;
    if (oldest !== undefined) structuralCache.delete(oldest);
  }
  structuralCache.set(lower, result);
  return result;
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
  // Cheap content-type-ish signal when the candidate carries one: a
  // video/manifest signal exempts the audio penalty (even without an
  // "audio-master" path); an explicit audio signal penalizes even an
  // "audio-master" path. Residual limit: most candidates carry no such
  // signal, so the pathname heuristic above remains the fallback.
  const signal = [
    candidate?.contentType,
    candidate?.mime,
    candidate?.mimeType,
    candidate?.content?.type,
    typeof candidate?.type === 'string' ? candidate.type : '',
  ]
    .filter((v) => typeof v === 'string' && v)
    .join(' ').toLowerCase();
  const hasVideoSignal = /video\/|mpegurl|vnd\.apple\.mpegurl/.test(signal);
  const hasAudioSignal = /(?:^|[/\s])audio(?:[/\s]|$)/.test(signal) || /audio\//.test(signal);
  if (text.includes('master')) score += 16;
  if (pathname.includes('index')) score += 12;
  if (text.includes('playlist')) score += 10;
  if (text.includes('manifest')) score += 10;
  if (pathname.includes('m3u8') || structural.includes('m3u8')) score += 8;
  if (DASH_RE.test(pathname)) score += 8;
  // An "audio-master" playlist is a master playlist, not an audio-only
  // rendition: do not penalize it just for containing the word "audio".
  if (!hasVideoSignal && (hasAudioSignal || (!isAudioMaster && text.includes('audio')))) score -= 18;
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
  // Only fatal media errors hard-reject: SRC_NOT_SUPPORTED (code 4) and
  // not-supported/not-allowed failures mean this element cannot play this
  // source. Decode errors (code 3) also hard-reject unless the element
  // already has playable frame data (readyState >= 2; readyState 1 is
  // metadata only, not playable). Transient errors (aborted/network,
  // codes 1-2) fall through to the normal checks below. An error with no
  // recognizable code/name keeps the old strict rejection unless the
  // element has ready data.
  if (videoEl.error) {
    const err = videoEl.error;
    const code = err && typeof err === 'object' ? err.code : undefined;
    const errText =
      typeof err === 'string'
        ? err.toLowerCase()
        : err && typeof err === 'object'
          ? `${err.name || ''} ${err.message || ''}`.toLowerCase()
          : '';
    const fatal =
      code === 4 || /not\s*-?\s*supported|not\s*-?\s*allowed/.test(errText);
    if (fatal) return false;
    if (code === 3) {
      const hasPlayableData = typeof videoEl.readyState === 'number' && videoEl.readyState >= 2;
      if (!hasPlayableData) return false;
    }
    const hasReadyData = typeof videoEl.readyState === 'number' && videoEl.readyState > 0;
    const transientKnown = code === 1 || code === 2;
    if (!hasReadyData && !transientKnown) return false;
  }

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

function rectContains(outer, inner) {
  if (!outer || !inner) return false;
  // Small tolerance for sub-pixel rounding / slight img overflow.
  const tol = 2;
  const nums = [outer.left, outer.top, outer.right, outer.bottom, inner.left, inner.top, inner.right, inner.bottom];
  if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) return false;
  return (
    outer.left <= inner.left + tol &&
    outer.top <= inner.top + tol &&
    outer.right >= inner.right - tol &&
    outer.bottom >= inner.bottom - tol
  );
}

function resolveThumbnailAnchor(el) {
  if (!el || typeof el !== 'object') return el || null;
  const tag = typeof el.tagName === 'string' ? el.tagName.toLowerCase() : '';
  if ((tag === 'img' || tag === 'ytd-thumbnail') && typeof el.closest === 'function') {
    try {
      const anchor = el.closest('a[href]');
      if (anchor) {
        // The anchor must plausibly wrap the media: reject an unrelated
        // enclosing link when the DOM/rects prove the media is outside
        // it. When neither contains() nor usable rects are available
        // (plain-object fixtures), keep the historical closest() result.
        let contained = null;
        if (typeof anchor.contains === 'function') {
          try {
            contained = anchor.contains(el);
          } catch {
            contained = null;
          }
        }
        if (contained === false) return el;
        let anchorRect;
        let elRect;
        try {
          anchorRect = typeof anchor.getBoundingClientRect === 'function' ? anchor.getBoundingClientRect() : null;
          elRect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
        } catch {
          anchorRect = elRect = null;
        }
        const elW = elRect ? (elRect.width ?? (elRect.right - elRect.left)) : 0;
        const elH = elRect ? (elRect.height ?? (elRect.bottom - elRect.top)) : 0;
        if (anchorRect && elRect && elW > 0 && elH > 0 && !rectContains(anchorRect, elRect)) {
          return el;
        }
        return anchor;
      }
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
    for (let stackIndex = 0; stackIndex < stack.length; stackIndex++) {
      const el = stack[stackIndex];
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
        // Occlusion: a deeper stack entry whose topmost element is an
        // unrelated element provably covering the point is covered by
        // that element -- fall through to the next candidate instead of
        // returning the occluded video. Only applied when the occluder's
        // rect proves coverage (rect-less fixtures keep stack semantics).
        // Residual limit: an occluder without a usable rect is not
        // recognized here; the scan below applies the stricter
        // elementFromPoint check.
        if (stackIndex > 0) {
          const topEl = stack[0];
          let topInsideVideo = topEl === videoEl;
          if (!topInsideVideo && topEl && typeof topEl === 'object') {
            try {
              topInsideVideo = Boolean(
                (typeof videoEl.contains === 'function' && videoEl.contains(topEl)) ||
                topEl.closest?.('video') === videoEl
              );
            } catch {
              topInsideVideo = false;
            }
          }
          if (!topInsideVideo && topEl && typeof topEl.getBoundingClientRect === 'function') {
            let topRect;
            try {
              topRect = topEl.getBoundingClientRect();
            } catch {
              topRect = null;
            }
            if (topRect && isPointInsideRect(x, y, topRect)) continue;
          }
        }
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

  // Remember the topmost hit-tested element (if any) for the occlusion
  // check in the scan below. The elementFromPoint branch that used to
  // re-derive a YouTube card here was dead code: matchFromStack already
  // applied the identical ytLink logic to this same element.
  let hitTop = null;
  if (stack && typeof stack === 'object' && typeof stack.length === 'number' && stack.length > 0) {
    hitTop = stack[0] && typeof stack[0] === 'object' ? stack[0] : null;
  }

  if (!stack && typeof doc.elementFromPoint === 'function') {
    try {
      const el = doc.elementFromPoint(x, y);
      if (el && typeof el === 'object') hitTop = el;
      const fromSingle = matchFromStack(el ? [el] : []);
      if (fromSingle) return fromSingle;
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
    if (!isPointInsideRect(x, y, rect)) continue;
    // Occluded video: the hit test's topmost element is neither this
    // video nor inside it, so this video is covered at the point --
    // fall through to the next candidate instead of returning it.
    if (hitTop && hitTop !== video) {
      let insideVideo = false;
      try {
        insideVideo = Boolean(
          (typeof video.contains === 'function' && video.contains(hitTop)) ||
          hitTop.closest?.('video') === video
        );
      } catch {
        insideVideo = false;
      }
      if (!insideVideo) continue;
    }
    return video;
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
