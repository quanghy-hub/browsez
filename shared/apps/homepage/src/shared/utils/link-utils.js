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
 * Source of a link the user has not picked one for: the browser's own icon cache.
 * `getFaviconUrl` falls back to the site's `/favicon.ico` where the endpoint does
 * not exist, so a saved link never sends its host name to a third party.
 */
const DEFAULT_FAVICON_SOURCE = FAVICON_SOURCES.chrome;

export function getDefaultFaviconSource() {
  return DEFAULT_FAVICON_SOURCE;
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
 * Last-resort hosted lookup for browsers without the `_favicon/` endpoint.
 * icon.horse finds the icon the site declares (SVG, apple-touch, manifest) —
 * the cases a bare `/favicon.ico` fetch misses — and answers 404 (with
 * `?fallback=404`, or an `X-Icon-Fallback` header otherwise) when the site
 * has none. Only ever appended where the browser endpoint is unavailable, so
 * Chromium links never send their host name here.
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
 *
 * This is the icon of links whose source is `google`, i.e. the user picked it
 * (or a row saved before `chrome` became the default). Never use it as the
 * default: it would hand every saved host name to Google.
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
  const parsed = new URL(url);
  return `chrome-extension://${chrome.runtime.id}/_favicon/?pageUrl=${encodeURIComponent(parsed.href)}&size=1024`;
}

export function getFaviconCandidates(url, source = FAVICON_SOURCES.google) {
  if (!isHttpUrl(url)) return [];
  try {
    const parsed = new URL(url);
    const candidates = [];

    if (parsed.hostname === 'mail.google.com') {
      candidates.push('https://ssl.gstatic.com/ui/v1/icons/mail/rfr/gmail.ico');
    }

    candidates.push(
      normalizeFaviconSource(source) === FAVICON_SOURCES.google
        ? getDefaultFaviconUrl(parsed.href)
        : getSiteFaviconUrl(parsed.href)
    );

    if (!supportsChromeFavicon()) {
      const fallback = getIconHorseUrl(parsed.href);
      if (fallback) candidates.push(fallback);
    }

    return candidates;
  } catch {
    return [];
  }
}

export function getFaviconCacheKey(url) {
  try {
    const parsed = new URL(url);
    const firstPathSegment = parsed.pathname.split('/').filter(Boolean)[0] || '';
    return firstPathSegment ? `${parsed.origin}/${firstPathSegment}` : parsed.origin;
  } catch {
    return '';
  }
}
