import {
  FAVICON_SOURCES,
  getDefaultFaviconUrl,
  getFaviconCacheKey,
  getFaviconCandidates,
  getFaviconUrl,
  normalizeFaviconSource,
  supportsChromeFavicon
} from '../shared/utils/link-utils.js';
import { fetchFaviconDataUrl } from './favicon-fetch.js';

export const FAVICON_CACHE_TTL = 1000 * 60 * 60 * 24 * 14;
// A letter fallback caused by a failed load (possibly just offline) is retried
// soon instead of being trusted for two weeks.
export const FAVICON_RETRY_TTL = 1000 * 60 * 30;

function isOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

export function createFaviconController({ getFaviconCache, persistFaviconCache, queueIdleTask }) {
  const pendingByKey = new Map();

  function getCacheEntry(url) {
    const key = getFaviconCacheKey(url);
    return key ? getFaviconCache()[key] : null;
  }

  function setCacheEntry(key, entry) {
    if (!key) return;
    // A low-resolution upgrade attempt is remembered on the entry itself, so
    // a site that only ships a 16/32px icon is not re-fetched on every render.
    const previous = getFaviconCache()[key];
    const lowResCheckedAt = entry.lowResCheckedAt ?? previous?.lowResCheckedAt;
    getFaviconCache()[key] = {
      ...entry,
      ...(lowResCheckedAt ? { lowResCheckedAt } : {}),
      updatedAt: Date.now()
    };
    persistFaviconCache(key);
  }

  function rememberFallback(key, { transient = false } = {}) {
    setCacheEntry(key, transient ? { fallback: true, ttl: FAVICON_RETRY_TTL } : { fallback: true });
  }

  function showFallback(element, iconWrap, img, title) {
    if (img.style) img.style.display = 'none';
    const cleanTitle = (title || '').trim() || '?';
    iconWrap.textContent = [...cleanTitle][0].toUpperCase();
    element.classList.add('fallback-ready');
  }

  function updateVisibleImages(key, dataUrl, fallbackTarget) {
    const relatedImages =
      typeof document === 'undefined'
        ? []
        : document.querySelectorAll(`img[data-favicon-key="${key}"]`);

    relatedImages.forEach((node) => {
      if (!node.isConnected) return;
      node.style.display = '';
      node.src = dataUrl;
      const item = node.closest('.link-item');
      const wrap = node.closest('.icon-wrap');
      item?.classList.remove('fallback-ready');
      if (wrap) {
        wrap.textContent = '';
        wrap.appendChild(node);
      }
    });

    const { element, iconWrap, img } = fallbackTarget;
    if (img && !img.isConnected) {
      if (img.style) img.style.display = '';
      img.src = dataUrl;
      element.classList.remove?.('fallback-ready');
      iconWrap.textContent = '';
      iconWrap.appendChild(img);
    }
  }

  function fetchAndCache(target, force = false) {
    const { link } = target;
    const key = getFaviconCacheKey(link.url);
    // The candidate list follows the link's source: a link that does not use Google must
    // not be fetched from Google (only the site's own icon is tried).
    const urls = getFaviconCandidates(link.url, link.faviconSource);
    if (!key || !urls.length || (!force && pendingByKey.has(key))) return;

    const pending = fetchFaviconDataUrl(urls)
      .then(({ dataUrl, sourceUrl }) => {
        setCacheEntry(key, { dataUrl, sourceUrl: sourceUrl || '' });
        updateVisibleImages(key, dataUrl, target);
      })
      .catch((err) => {
        const cached = getFaviconCache()[key];
        if (cached?.dataUrl?.startsWith?.('data:')) {
          // Keep the cached icon: a failed refresh (offline, CORS, 404) must
          // not replace a good icon with a letter.
          return;
        }
        // The bytes could not be read (offline, or CORS/host permissions
        // blocked in Firefox MV3). An <img> loads cross-origin without CORS,
        // so show the direct icon URL once; if that load fails too,
        // img.onerror remembers a brief fallback. A remote URL is displayed,
        // never cached as if it were icon bytes.
        const directUrl = link.faviconUrl || getDefaultFaviconUrl(link.url);
        if (directUrl && !isOffline() && target.img.src !== directUrl) {
          updateVisibleImages(key, directUrl, target);
          return;
        }
        if (err?.networkError || isOffline()) {
          // Offline / unreachable: retry soon instead of trusting the letter.
          if (!cached?.dataUrl) {
            rememberFallback(key, { transient: true });
            showFallback(target.element, target.iconWrap, target.img, link.title);
          }
          return;
        }
        rememberFallback(key);
        showFallback(target.element, target.iconWrap, target.img, link.title);
      })
      .finally(() => pendingByKey.delete(key));

    pendingByKey.set(key, pending);
  }

  function attach({ element, iconWrap, img, link }) {
    const faviconSource = normalizeFaviconSource(link.faviconSource);
    const key = getFaviconCacheKey(link.url);

    img.alt = '';
    img.loading = 'eager';
    img.decoding = 'async';
    img.onerror = () => {
      // A failed image load may just mean "offline": remember it only briefly.
      if (key) rememberFallback(key, { transient: true });
      showFallback(element, iconWrap, img, link.title);
    };

    if (faviconSource === FAVICON_SOURCES.chrome && supportsChromeFavicon()) {
      img.src = getFaviconUrl(link.url, FAVICON_SOURCES.chrome);
      iconWrap.appendChild(img);
      return;
    }

    img.dataset.faviconKey = key;
    img.onload = () => {
      // Check if image is Google's 16x16 placeholder globe:
      // When a site has no favicon, Google returns a 16x16 icon even when a larger size was requested.
      const isGoogleHost =
        typeof img.src === 'string' &&
        (img.src.includes('google.com') || img.src.includes('gstatic.com'));
      if (isGoogleHost && img.naturalWidth <= 16 && img.naturalHeight <= 16) {
        // Google has no bigger icon for this host. Try the remaining
        // candidates once (icon.horse where available), and remember the
        // attempt so later renders do not refetch the same dead end.
        setCacheEntry(key, { fallback: true, lowResCheckedAt: Date.now() });
        showFallback(element, iconWrap, img, link.title);
        fetchAndCache({ element, iconWrap, img, link }, true);
        return;
      }

      if (img.dataset.refreshedLowRes || !img.naturalWidth || !img.naturalHeight) return;
      if (Math.min(img.naturalWidth, img.naturalHeight) >= 48) return;
      img.dataset.refreshedLowRes = '1';
      const current = getCacheEntry(link.url);
      if (current?.lowResCheckedAt && Date.now() - current.lowResCheckedAt <= FAVICON_CACHE_TTL) {
        return;
      }
      setCacheEntry(key, { ...(current || {}), lowResCheckedAt: Date.now() });
      fetchAndCache({ element, iconWrap, img, link }, true);
    };

    const entry = getCacheEntry(link.url);
    const ttl = Number.isFinite(entry?.ttl) ? entry.ttl : FAVICON_CACHE_TTL;
    const isFresh =
      entry && Date.now() - (entry.updatedAt || 0) <= ttl && (entry.dataUrl || entry.fallback);

    if (entry?.fallback) {
      showFallback(element, iconWrap, img, link.title);
    } else if (entry?.dataUrl) {
      img.src = entry.dataUrl;
      iconWrap.appendChild(img);
    } else {
      showFallback(element, iconWrap, img, link.title);
    }

    if (!isFresh) {
      queueIdleTask(() => fetchAndCache({ element, iconWrap, img, link }));
    }
  }

  return { attach };
}
