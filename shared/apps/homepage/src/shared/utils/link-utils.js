import { isHttpUrl, autoTitle } from '../url-kit/index.js';

export { isHttpUrl, autoTitle };

export const FAVICON_SOURCES = Object.freeze({
  google: 'google',
  chrome: 'chrome'
});

// 128px stays sharp at the largest icon size on 2x screens while keeping the
// cached data URLs a fraction of the old 256px ones.
export const FAVICON_SIZE = 128;

export function normalizeFaviconSource(source) {
  return source === FAVICON_SOURCES.chrome ? FAVICON_SOURCES.chrome : FAVICON_SOURCES.google;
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

export function getFaviconUrl(url, source = FAVICON_SOURCES.google) {
  if (!isHttpUrl(url)) return '';
  const selectedSource = normalizeFaviconSource(source);
  // A link synced from Chrome keeps its "chrome" choice, but browsers without
  // the endpoint (Firefox) render the Google icon instead of a broken image.
  if (selectedSource === FAVICON_SOURCES.google || !supportsChromeFavicon()) {
    return getDefaultFaviconUrl(url);
  }
  const parsed = new URL(url);
  return `chrome-extension://${chrome.runtime.id}/_favicon/?pageUrl=${encodeURIComponent(parsed.href)}&size=1024`;
}

export function getFaviconCandidates(url) {
  if (!isHttpUrl(url)) return [];
  try {
    const parsed = new URL(url);
    const candidates = [];

    if (parsed.hostname === 'mail.google.com') {
      candidates.push('https://ssl.gstatic.com/ui/v1/icons/mail/rfr/gmail.ico');
    }

    candidates.push(getDefaultFaviconUrl(parsed.href));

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
