import { isHttpUrl, autoTitle } from '../url-kit/index.js';

export { isHttpUrl, autoTitle };

export const FAVICON_SOURCES = Object.freeze({
  google: 'google',
  chrome: 'chrome'
});

// 128px stays sharp at the largest icon size on 2x screens while keeping the
// cached data URLs a fraction of the old 256px ones.
const FAVICON_SIZE = 128;

export function normalizeFaviconSource(source) {
  return source === FAVICON_SOURCES.chrome ? FAVICON_SOURCES.chrome : FAVICON_SOURCES.google;
}

/**
 * Default source for newly added links: the browser's own `_favicon/` cache
 * where it exists (Chromium), so typing/opening a link never leaks its
 * hostname to Google S2 by default. Platforms without `_favicon/` (Firefox)
 * use Google S2 (128px), with the site's `/favicon.ico` and `icon.horse` as
 * fallbacks in the controller.
 */
export function getDefaultFaviconSource() {
  return supportsChromeFavicon() ? FAVICON_SOURCES.chrome : FAVICON_SOURCES.google;
}

/** The site's own icon: the fallback when the browser has no icon cache to read. */
function getSiteFaviconUrl(url) {
  if (!isHttpUrl(url)) return '';
  try {
    return `${new URL(url).origin}/favicon.ico`;
  } catch {
    return '';
  }
}

/**
 * Last-resort hosted lookup for icons Google S2 misses or returns blurry
 * (SVG, apple-touch, manifest). icon.horse answers 404 (with `?fallback=404`,
 * or an `X-Icon-Fallback` header otherwise) when the site has none.
 */
export function getIconHorseUrl(url) {
  if (!isHttpUrl(url)) return '';
  try {
    return `https://icon.horse/icon/${new URL(url).hostname}?fallback=404`;
  } catch {
    return '';
  }
}

/** The `_favicon/` endpoint only exists in Chromium extensions (not Firefox). */
export function supportsChromeFavicon() {
  if (typeof chrome === 'undefined' || !chrome.runtime?.id) return false;
  if (typeof chrome.runtime.getURL !== 'function') return true;
  try {
    return chrome.runtime.getURL('').startsWith('chrome-extension://');
  } catch {
    return false;
  }
}

/**
 * Google S2 favicon URL for a link. Only the host name is sent — never the
 * path or query, which can carry document ids or tokens.
 */
export function getDefaultFaviconUrl(url) {
  if (!isHttpUrl(url)) return '';
  try {
    const { hostname } = new URL(url);
    return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(hostname)}&sz=${FAVICON_SIZE}`;
  } catch {
    return '';
  }
}

export function getFaviconUrl(url, source = getDefaultFaviconSource()) {
  if (!isHttpUrl(url)) return '';
  const selectedSource = normalizeFaviconSource(source);
  if (selectedSource === FAVICON_SOURCES.google) return getDefaultFaviconUrl(url);
  // A link synced from Chrome keeps its "chrome" choice; browsers without the
  // endpoint (Firefox) render the site's own icon instead of a broken image and
  // instead of asking Google for it.
  if (!supportsChromeFavicon()) return getSiteFaviconUrl(url);
  try {
    const parsed = new URL(url);
    return `chrome-extension://${chrome.runtime.id}/_favicon/?pageUrl=${encodeURIComponent(parsed.href)}&size=1024`;
  } catch {
    return '';
  }
}

// NOTE: these CDN URLs track mutable refs (@latest / default branch), so
// the bytes are never trusted by URL alone: the Worker screens SVG content
// and serves it under a CSP sandbox, and the client requires an image
// content-type/data-URL prefix before caching (favicon-fetch.js).
const THESVG_BASE = 'https://cdn.jsdelivr.net/npm/@thesvg/static@latest/dist/svg';
const DASHBOARD_ICONS_BASE = 'https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/svg';

// Verified vector SVGs for login-walled Google apps (2026 gradient refresh
// from @thesvg/static) and dark-mode invisible brands (GitHub light).
export const CURATED_ICON_URLS = Object.freeze({
  'drive.google.com': `${THESVG_BASE}/google-drive-2026/default.svg`,
  'keep.google.com': `${THESVG_BASE}/google-keep-2026/default.svg`,
  'docs.google.com': `${THESVG_BASE}/google-docs-2026/default.svg`,
  'sheets.google.com': `${THESVG_BASE}/google-sheets-2026/default.svg`,
  'slides.google.com': `${THESVG_BASE}/google-slides-2026/default.svg`,
  'calendar.google.com': `${THESVG_BASE}/google-calendar-2026/default.svg`,
  'meet.google.com': `${THESVG_BASE}/google-meet-2026/default.svg`,
  'mail.google.com': `${THESVG_BASE}/gmail-2026/default.svg`,
  'translate.google.com': `${THESVG_BASE}/google-translate-2026/default.svg`,
  'forms.google.com': `${THESVG_BASE}/google-forms-2026/default.svg`,
  'contacts.google.com': `${THESVG_BASE}/google-contacts-2026/default.svg`,
  'photos.google.com': `${DASHBOARD_ICONS_BASE}/google-photos.svg`,
  'maps.google.com': `${DASHBOARD_ICONS_BASE}/google-maps.svg`,
  'colab.research.google.com': `${DASHBOARD_ICONS_BASE}/google-colab.svg`,
  'github.com': `${DASHBOARD_ICONS_BASE}/github-light.svg`,
  'www.github.com': `${DASHBOARD_ICONS_BASE}/github-light.svg`
});

export function getCuratedIconUrl(url) {
  if (!isHttpUrl(url)) return '';
  try {
    const host = new URL(url).hostname.toLowerCase();
    return Object.prototype.hasOwnProperty.call(CURATED_ICON_URLS, host)
      ? CURATED_ICON_URLS[host]
      : '';
  } catch {
    return '';
  }
}

export function getFaviconCandidates(url, source = FAVICON_SOURCES.google) {
  if (!isHttpUrl(url)) return [];
  try {
    const parsed = new URL(url);
    const candidates = [];

    const isGoogle = normalizeFaviconSource(source) === FAVICON_SOURCES.google;
    if (isGoogle) {
      const curated = getCuratedIconUrl(parsed.href);
      if (curated) candidates.push(curated);
      // The Gmail special case is a Google-source optimisation only: an
      // explicit chrome choice must never be overridden by it.
      if (parsed.hostname === 'mail.google.com') {
        candidates.push('https://ssl.gstatic.com/ui/v1/icons/mail/rfr/gmail.ico');
      }
    }

    if (!isGoogle && supportsChromeFavicon()) {
      const chromeUrl = getFaviconUrl(parsed.href, FAVICON_SOURCES.chrome);
      if (chromeUrl) candidates.push(chromeUrl);
    } else {
      candidates.push(
        isGoogle ? getDefaultFaviconUrl(parsed.href) : getSiteFaviconUrl(parsed.href)
      );
    }

    if (!supportsChromeFavicon() && isGoogle) {
      const siteIcon = getSiteFaviconUrl(parsed.href);
      if (siteIcon) candidates.push(siteIcon);
    }
    // Always append icon.horse after Google S2 / site icon so Chromium also gets
    // a high-res CORS-permitted fallback instead of locking into blurry `_favicon/`.
    if (isGoogle || !supportsChromeFavicon()) {
      const fallback = getIconHorseUrl(parsed.href);
      if (fallback) candidates.push(fallback);
    }

    return candidates;
  } catch {
    return [];
  }
}

export function getFaviconCacheKey(url) {
  if (!isHttpUrl(url)) return '';
  try {
    // Full normalized path, but NOT the query: embedding `?token=...` in a
    // persisted chrome.storage key copies credentials into every favicon
    // entry key (retained after the link is deleted, visible to other-tab
    // handling). A favicon is per origin+path anyway (Google/icon.horse key
    // on hostname; path keeps /a/x vs /a/y distinct), so distinct queries
    // on one path safely share an icon. Root ("/") keeps the bare origin
    // for legacy cache compatibility.
    const parsed = new URL(url);
    const path = parsed.pathname === '/' ? '' : parsed.pathname;
    return `${parsed.origin}${path}`;
  } catch {
    return '';
  }
}
