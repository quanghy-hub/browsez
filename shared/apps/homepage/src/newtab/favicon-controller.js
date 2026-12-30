import {
  FAVICON_SOURCES,
  getCuratedIconUrl,
  getDefaultFaviconUrl,
  getFaviconCacheKey,
  getFaviconCandidates,
  getFaviconUrl,
  getIconHorseUrl,
  normalizeFaviconSource,
  supportsChromeFavicon
} from '../shared/utils/link-utils.js';
import { fetchFaviconDataUrl, fetchWorkerFaviconDataUrl } from './favicon-fetch.js';

export const FAVICON_CACHE_TTL = 1000 * 60 * 60 * 24 * 14;
// A letter fallback caused by a failed load (possibly just offline) is retried
// soon instead of being trusted for two weeks.
export const FAVICON_RETRY_TTL = 1000 * 60 * 30;
// Bump when icon provenance/catalog changes so stale blurry curated entries
// (e.g. 2020 flat or 20x20 Google Drive, 32x32 "G" Keep/Docs, dark GitHub) auto-upgrade.
export const FAVICON_RESOLVER_VERSION = 4;

function isOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

export function createFaviconController({
  getFaviconCache,
  persistFaviconCache,
  queueIdleTask,
  getSyncConfig = () => null
}) {
  const pendingByKey = new Map();
  let attachCount = 0;

  // Bound parallel favicon fetches: a fresh tab can attach dozens of tiles at
  // once, and unbounded per-tile fetches saturated the network/CPU on mobile.
  const MAX_CONCURRENT_FAVICON_FETCHES = 4;
  let activeFaviconFetches = 0;
  const faviconFetchWaiters = [];
  function acquireFaviconFetchSlot() {
    if (activeFaviconFetches < MAX_CONCURRENT_FAVICON_FETCHES) {
      activeFaviconFetches += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => faviconFetchWaiters.push(resolve));
  }
  function releaseFaviconFetchSlot() {
    const next = faviconFetchWaiters.shift();
    if (next) {
      next();
    } else if (activeFaviconFetches > 0) {
      activeFaviconFetches -= 1;
    }
  }

  function getCacheEntry(url) {
    const key = getFaviconCacheKey(url);
    return key ? getFaviconCache()[key] : null;
  }

  function setCacheEntry(key, entry) {
    if (!key) return;
    // A low-resolution upgrade attempt is remembered on the entry itself, so
    // a site that only ships a 16/32px icon is not re-fetched on every render.
    // Switching sources resets it: a Google icon must be judged on its own size.
    const previous = getFaviconCache()[key];
    const lowResCheckedAt =
      entry.lowResCheckedAt ??
      (previous?.faviconSource === entry.faviconSource ? previous?.lowResCheckedAt : undefined);
    getFaviconCache()[key] = {
      ...entry,
      ...(lowResCheckedAt ? { lowResCheckedAt } : {}),
      updatedAt: Date.now()
    };
    try {
      persistFaviconCache(key);
    } catch (err) {
      // A synchronous storage failure must never turn a good fetch into a
      // failed fallback: the in-memory entry is already recorded.
      try {
        console.debug?.('[favicon-controller] persistFaviconCache failed', err?.message || err);
      } catch {
        // ignore logging failures
      }
    }
  }

  function rememberFallback(key, { transient = false } = {}) {
    // Never clobber a previously good icon/chrome fallback with a transient
    // letter tile (e.g. a momentary offline <img> error).
    const previous = key ? getFaviconCache()[key] : null;
    const preserved = {};
    if (previous?.dataUrl && String(previous.dataUrl).startsWith('data:')) {
      preserved.dataUrl = previous.dataUrl;
      if (previous.sourceUrl) preserved.sourceUrl = previous.sourceUrl;
      if (previous.faviconSource) preserved.faviconSource = previous.faviconSource;
    }
    if (previous?.chromeFallback) preserved.chromeFallback = true;
    setCacheEntry(key, {
      ...preserved,
      fallback: true,
      ...(transient ? { ttl: FAVICON_RETRY_TTL } : {})
    });
  }

  function showFallback(element, iconWrap, img, title) {
    if (img.style) img.style.display = 'none';
    const cleanTitle = (title || '').trim() || '?';
    iconWrap.textContent = [...cleanTitle][0].toUpperCase();
    // The letter duplicates the visible link label: keep it out of the a11y tree.
    try {
      iconWrap.setAttribute?.('aria-hidden', 'true');
    } catch {
      // decorative only; ignore DOMs without setAttribute
    }
    element.classList.add('fallback-ready');
  }

  function escapeAttr(value) {
    return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(value)
      : String(value).replace(/["\\]/g, '\\$&');
  }

  function isGoogleS2Url(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl) return false;
    try {
      const parsed = new URL(rawUrl);
      return (
        parsed.hostname === 'www.google.com' && parsed.pathname.startsWith('/s2/favicons')
      );
    } catch {
      return false;
    }
  }

  function isChromeFaviconUrl(rawUrl) {
    return (
      typeof rawUrl === 'string' &&
      rawUrl.startsWith('chrome-extension://') &&
      rawUrl.includes('/_favicon/')
    );
  }

  function showChromeFallback(target, link, key, { persist = false } = {}) {
    const chromeUrl = getFaviconUrl(link.url, FAVICON_SOURCES.chrome);
    if (!chromeUrl) return false;
    if (persist && key) {
      // Short retry TTL: `_favicon/` is only a temporary safety net until
      // Google S2 or icon.horse returns a crisp icon.
      setCacheEntry(key, {
        chromeFallback: true,
        faviconSource: FAVICON_SOURCES.google,
        ttl: FAVICON_RETRY_TTL
      });
    }
    updateVisibleImages(key, chromeUrl, target);
    return true;
  }

  function updateVisibleImages(key, dataUrl, fallbackTarget) {
    const isChromeUrl = isChromeFaviconUrl(dataUrl);
    const applyToNode = (node) => {
      if (node.dataset) {
        if (isChromeUrl) node.dataset.chromeFallbackTried = '1';
        else delete node.dataset.chromeFallbackTried;
      }
      if (node.style) node.style.display = '';
      if (String(dataUrl).startsWith('data:')) {
        node.loading = 'eager';
        node.decoding = 'sync';
      }
      if (node.src !== dataUrl) node.src = dataUrl;
    };
    const ensureMounted = (wrap, item, node) => {
      item?.classList.remove('fallback-ready');
      if (!wrap) return;
      try {
        wrap.removeAttribute?.('aria-hidden');
      } catch {
        // ignore
      }
      // Never detach/re-insert an <img> already inside its wrapper: Chromium
      // flickers when a connected image is cleared and re-appended.
      const alreadyMounted =
        typeof wrap.contains === 'function' ? wrap.contains(node) : false;
      if (!alreadyMounted) {
        wrap.textContent = '';
        wrap.appendChild(node);
      }
    };
    const relatedImages =
      typeof document === 'undefined'
        ? []
        : document.querySelectorAll(`img[data-favicon-key="${escapeAttr(key)}"]`);

    let updatedFallback = false;
    relatedImages.forEach((node) => {
      if (!node.isConnected) return;
      if (node === fallbackTarget.img) updatedFallback = true;
      applyToNode(node);
      ensureMounted(node.closest('.icon-wrap'), node.closest('.link-item'), node);
    });

    const { element, iconWrap, img } = fallbackTarget;
    if (img && !updatedFallback) {
      applyToNode(img);
      ensureMounted(iconWrap, element, img);
    }
  }

  function measureImageSize(dataUrl, timeoutMs = 8000) {
    if (typeof Image !== 'function') return Promise.resolve(null);
    return new Promise((resolve) => {
      const probe = new Image();
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(value);
      };
      const timer =
        typeof setTimeout === 'function' && timeoutMs > 0
          ? setTimeout(() => finish(null), timeoutMs)
          : null;
      probe.onload = () =>
        finish({ width: probe.naturalWidth || 0, height: probe.naturalHeight || 0 });
      probe.onerror = () => finish(null);
      probe.src = dataUrl;
    });
  }

  function resolveWithFallback(pageUrl, urls, { force = false } = {}) {
    const curatedUrl = getCuratedIconUrl(pageUrl);
    // Curated 2026 SVGs are fetched directly from the global CDN first so an
    // older deployed Worker (e.g. v2 serving 2020 flat Drive) can never shadow
    // them or falsely stamp them as the latest resolver version.
    if (curatedUrl) {
      return fetchFaviconDataUrl([curatedUrl], { force })
        .then((res) => ({ ...res, edgeVersion: FAVICON_RESOLVER_VERSION }))
        .catch(() => {
          const rest = urls.filter((u) => u !== curatedUrl);
          return fetchFaviconDataUrl(rest, { force });
        });
    }
    const syncConfig = (() => {
      try {
        return getSyncConfig?.() || null;
      } catch {
        return null;
      }
    })();
    if (syncConfig?.workerUrl && syncConfig?.apiCode) {
      return fetchWorkerFaviconDataUrl(syncConfig.workerUrl, syncConfig.apiCode, pageUrl, {
        force
      }).catch((err) => {
        try {
          console.debug?.('[favicon-controller] worker resolver fallback', err?.message || err);
        } catch {
          // ignore logging failures
        }
        return fetchFaviconDataUrl(urls, { force });
      });
    }
    return fetchFaviconDataUrl(urls, { force });
  }

  function tryUpgradeBlurryChromeIcon(target, linkSnapshot, key, currentMinSize, { persist }) {
    const urls = [
      getCuratedIconUrl(linkSnapshot.url),
      getDefaultFaviconUrl(linkSnapshot.url),
      getIconHorseUrl(linkSnapshot.url)
    ].filter(Boolean);
    const pendingKey = `${key}::chrome-upgrade`;
    if (!key || !urls.length || pendingByKey.has(pendingKey)) return;

    const pending = resolveWithFallback(linkSnapshot.url, urls, { force: true })
      .then(async ({ dataUrl, sourceUrl }) => {
        if (typeof Image === 'function' && !dataUrl.startsWith('data:image/svg+xml')) {
          const size = await measureImageSize(dataUrl);
          if (!size || Math.min(size.width, size.height) <= currentMinSize) return;
        }
        if (persist) {
          setCacheEntry(key, {
            dataUrl,
            sourceUrl: sourceUrl || '',
            faviconSource: normalizeFaviconSource(linkSnapshot.faviconSource),
            edgeVersion: FAVICON_RESOLVER_VERSION
          });
        }
        updateVisibleImages(key, dataUrl, target);
      })
      .catch(() => {
        // Keep the existing `_favicon/` icon when neither Google S2 nor icon.horse is sharper.
      })
      .finally(() => pendingByKey.delete(pendingKey));

    pendingByKey.set(pendingKey, pending);
  }

  function tryUpgradeWithIconHorse(target, link, key, currentMinSize, { fallbackToChrome = false } = {}) {
    const linkSnapshot = { url: link.url, title: link.title, faviconSource: link.faviconSource };
    const iconHorseUrl = getIconHorseUrl(linkSnapshot.url);
    const pendingKey = `${key}::icon-horse-upgrade`;
    if (!key || !iconHorseUrl || pendingByKey.has(pendingKey)) return;

    const pending = fetchFaviconDataUrl([iconHorseUrl], { force: true })
      .then(async ({ dataUrl, sourceUrl }) => {
        if (typeof Image === 'function' && !dataUrl.startsWith('data:image/svg+xml')) {
          const size = await measureImageSize(dataUrl);
          if (!size || Math.min(size.width, size.height) <= currentMinSize) {
            if (fallbackToChrome && supportsChromeFavicon()) {
              showChromeFallback(target, linkSnapshot, key, { persist: true });
            }
            return;
          }
        }
        setCacheEntry(key, {
          dataUrl,
          sourceUrl: sourceUrl || iconHorseUrl,
          faviconSource: normalizeFaviconSource(linkSnapshot.faviconSource),
          lowResCheckedAt: Date.now()
        });
        updateVisibleImages(key, dataUrl, target);
      })
      .catch(() => {
        // Only drop to temporary `_favicon/` if icon.horse also failed.
        if (fallbackToChrome && supportsChromeFavicon()) {
          showChromeFallback(target, linkSnapshot, key, { persist: true });
        }
      })
      .finally(() => pendingByKey.delete(pendingKey));

    pendingByKey.set(pendingKey, pending);
  }

  function fetchAndCache(target, force = false) {
    const { link } = target;
    // Snapshot before any await: callers may mutate/reuse the link object.
    const linkSnapshot = {
      url: link.url,
      title: link.title,
      faviconSource: link.faviconSource,
      faviconUrl: link.faviconUrl
    };
    const key = getFaviconCacheKey(linkSnapshot.url);
    const hasCurated = Boolean(getCuratedIconUrl(linkSnapshot.url));
    // Curated domains always resolve through the unified v3 SVG/Worker path
    // even if a link still carries a legacy `chrome` source, so they never
    // flash `_favicon/` on open and are cached persistently.
    const faviconSource = hasCurated
      ? FAVICON_SOURCES.google
      : normalizeFaviconSource(linkSnapshot.faviconSource);
    const pendingKey = `${key}::${faviconSource}`;
    // The candidate list follows the link's source: a link that does not use Google must
    // not be fetched from Google (only the site's own icon is tried).
    const urls = getFaviconCandidates(linkSnapshot.url, faviconSource);
    if (!key || !urls.length) return;
    const existingPending = pendingByKey.get(pendingKey);
    if (existingPending) {
      // A forced refresh supersedes a non-force request already in flight.
      if (!(force && existingPending.force !== true)) return;
    }
    const pendingRecord = { force: force === true, promise: null };
    // Request-generation guard: a forced refresh supersedes the in-flight
    // record in pendingByKey, so a slower superseded fetch must not write
    // its (stale) result over the fresher forced refresh when it lands.
    const isCurrent = () => pendingByKey.get(pendingKey) === pendingRecord;

    const runFetch = () =>
      faviconSource === FAVICON_SOURCES.google
        ? resolveWithFallback(linkSnapshot.url, urls, { force })
        : fetchFaviconDataUrl(urls, { force });
    const fetchPromise = acquireFaviconFetchSlot().then(runFetch);
    fetchPromise.then(releaseFaviconFetchSlot, releaseFaviconFetchSlot);

    const pending = fetchPromise
      .then(({ dataUrl, sourceUrl, edgeVersion }) => {
        if (!isCurrent()) return;
        const nextVersion = Number.isFinite(edgeVersion) && edgeVersion > 0 ? edgeVersion : 0;
        const entry = {
          dataUrl,
          sourceUrl: sourceUrl || '',
          faviconSource,
          ...(nextVersion ? { edgeVersion: nextVersion } : {})
        };
        setCacheEntry(key, entry);
        updateVisibleImages(key, dataUrl, target);
      })
      .catch((err) => {
        if (!isCurrent()) return;
        const cached = getFaviconCache()[key];
        if (cached?.dataUrl?.startsWith?.('data:')) {
          // Keep the cached icon: a failed refresh (offline, CORS, 404) must
          // not replace a good icon with a letter.
          return;
        }
        // When Google S2 answered without a real icon (404, placeholder globe, non-image),
        // fall back to Chromium's local `_favicon/` endpoint instead of retrying Google.
        if (
          faviconSource === FAVICON_SOURCES.google &&
          supportsChromeFavicon() &&
          !err?.networkError &&
          showChromeFallback(target, linkSnapshot, key, { persist: !err?.transientError })
        ) {
          return;
        }
        // The bytes could not be read (offline, or CORS/host permissions
        // blocked in Firefox MV3). An <img> loads cross-origin without CORS,
        // so show the direct icon URL once for matching sources (never leak a
        // chrome-source link's hostname to Google S2).
        const directUrl =
          linkSnapshot.faviconUrl ||
          (faviconSource === FAVICON_SOURCES.google ? getDefaultFaviconUrl(linkSnapshot.url) : '');
        if (directUrl && !isOffline() && target.img.src !== directUrl) {
          updateVisibleImages(key, directUrl, target);
          return;
        }
        if (
          faviconSource === FAVICON_SOURCES.google &&
          supportsChromeFavicon() &&
          showChromeFallback(target, linkSnapshot, key)
        ) {
          return;
        }
        if (err?.networkError || err?.transientError || isOffline()) {
          // Offline / unreachable / 5xx / 429: retry soon instead of trusting the letter.
          if (!cached?.dataUrl) {
            rememberFallback(key, { transient: true });
            showFallback(target.element, target.iconWrap, target.img, linkSnapshot.title);
          }
          return;
        }
        rememberFallback(key);
        showFallback(target.element, target.iconWrap, target.img, linkSnapshot.title);
      })
      .finally(() => {
        if (pendingByKey.get(pendingKey) === pendingRecord) pendingByKey.delete(pendingKey);
      });

    pendingRecord.promise = pending;
    pendingByKey.set(pendingKey, pendingRecord);
  }

  function attach({ element, iconWrap, img, link, index }) {
    // Snapshot before async <img> callbacks: the caller may mutate the link.
    const linkSnapshot = {
      url: link?.url,
      title: link?.title,
      faviconSource: link?.faviconSource,
      faviconUrl: link?.faviconUrl
    };
    const hasCurated = Boolean(getCuratedIconUrl(linkSnapshot.url));
    const faviconSource = hasCurated
      ? FAVICON_SOURCES.google
      : normalizeFaviconSource(linkSnapshot.faviconSource);
    const key = getFaviconCacheKey(linkSnapshot.url);
    const tileIndex = Number.isInteger(index) ? index : attachCount++;

    img.alt = '';
    img.loading = tileIndex < 12 ? 'eager' : 'lazy';
    img.decoding = 'async';
    img.onerror = () => {
      // If Google S2 failed to load (offline, blocked, 404), try Chromium's local
      // `_favicon/` endpoint once before falling back to a letter tile.
      if (
        faviconSource === FAVICON_SOURCES.google &&
        supportsChromeFavicon() &&
        !img.dataset?.chromeFallbackTried
      ) {
        const chromeUrl = getFaviconUrl(linkSnapshot.url, FAVICON_SOURCES.chrome);
        if (chromeUrl) {
          if (img.dataset) img.dataset.chromeFallbackTried = '1';
          if (img.style) img.style.display = '';
          element.classList.remove?.('fallback-ready');
          try {
            iconWrap.removeAttribute?.('aria-hidden');
          } catch {
            // ignore
          }
          iconWrap.textContent = '';
          iconWrap.appendChild(img);
          img.src = chromeUrl;
          return;
        }
      }
      // A failed image load may just mean "offline": remember it only briefly.
      if (key) rememberFallback(key, { transient: true });
      showFallback(element, iconWrap, img, linkSnapshot.title);
    };

    if (img.dataset && key) img.dataset.faviconKey = key;

    if (faviconSource === FAVICON_SOURCES.chrome && supportsChromeFavicon()) {
      // Reuse a previously upgraded (persisted) icon instead of re-fetching
      // the blurry `_favicon/` image and re-upgrading on every new tab.
      const cached = key ? getCacheEntry(linkSnapshot.url) : null;
      const cachedUpgraded =
        cached?.dataUrl?.startsWith?.('data:') && !isChromeFaviconUrl(cached.sourceUrl)
          ? cached.dataUrl
          : '';
      img.src = cachedUpgraded || getFaviconUrl(linkSnapshot.url, FAVICON_SOURCES.chrome);
      // Keep direct Chrome source render immediate, but upgrade visibly
      // blurry (< 48px) non-curated legacy icons once loaded.
      img.onload = () => {
        if (img.dataset?.chromeUpgradeTried) return;
        if (!img.naturalWidth || !img.naturalHeight) return;
        const minSize = Math.min(img.naturalWidth, img.naturalHeight);
        if (minSize >= 48) return;
        if (img.dataset) img.dataset.chromeUpgradeTried = '1';
        tryUpgradeBlurryChromeIcon(
          { element, iconWrap, img },
          linkSnapshot,
          key,
          minSize,
          { persist: true }
        );
      };
      iconWrap.appendChild(img);
      return;
    }
    img.onload = () => {
      // A local `_favicon/` fallback icon < 48px gets one non-looping upgrade
      // attempt (never stamping lowResCheckedAt onto chromeFallback entries).
      if (isChromeFaviconUrl(img.src)) {
        if (img.dataset?.chromeUpgradeTried) return;
        if (!img.naturalWidth || !img.naturalHeight) return;
        const minSize = Math.min(img.naturalWidth, img.naturalHeight);
        if (minSize >= 48) return;
        if (img.dataset) img.dataset.chromeUpgradeTried = '1';
        tryUpgradeBlurryChromeIcon(
          { element, iconWrap, img },
          linkSnapshot,
          key,
          minSize,
          { persist: faviconSource === FAVICON_SOURCES.google }
        );
        return;
      }
      // Check if image is Google S2's 16x16 placeholder globe:
      // Parse hostname/pathname strictly so links to google.com loaded elsewhere aren't flagged.
      if (isGoogleS2Url(img.src) && img.naturalWidth <= 16 && img.naturalHeight <= 16) {
        const current = getCacheEntry(linkSnapshot.url);
        if (current?.lowResCheckedAt && Date.now() - current.lowResCheckedAt <= FAVICON_CACHE_TTL) {
          return;
        }
        // A legitimately 16x16 site icon that we already cached/shown must
        // not be discarded as a placeholder globe.
        if (current?.dataUrl) {
          return;
        }
        // Try icon.horse before falling back temporarily to Chromium `_favicon/`.
        if (getIconHorseUrl(linkSnapshot.url)) {
          tryUpgradeWithIconHorse(
            { element, iconWrap, img },
            linkSnapshot,
            key,
            Math.min(img.naturalWidth, img.naturalHeight),
            { fallbackToChrome: supportsChromeFavicon() }
          );
          return;
        }
        if (supportsChromeFavicon()) {
          showChromeFallback({ element, iconWrap, img }, linkSnapshot, key, { persist: true });
          return;
        }
        setCacheEntry(key, { fallback: true, lowResCheckedAt: Date.now() });
        showFallback(element, iconWrap, img, linkSnapshot.title);
        fetchAndCache({ element, iconWrap, img, link: linkSnapshot }, true);
        return;
      }

      if (img.dataset.refreshedLowRes || !img.naturalWidth || !img.naturalHeight) return;
      if (Math.min(img.naturalWidth, img.naturalHeight) >= 48) return;
      img.dataset.refreshedLowRes = '1';
      const current = getCacheEntry(linkSnapshot.url);
      const cachedFromChrome =
        current?.faviconSource === FAVICON_SOURCES.chrome || isChromeFaviconUrl(current?.sourceUrl);
      // A blurry icon cached from Chromium's local `_favicon/` must be refreshed
      // from Google S2, not merely upgraded through icon.horse.
      if (cachedFromChrome && faviconSource === FAVICON_SOURCES.google) {
        fetchAndCache({ element, iconWrap, img, link: linkSnapshot }, true);
        return;
      }
      if (current?.lowResCheckedAt && Date.now() - current.lowResCheckedAt <= FAVICON_CACHE_TTL) {
        return;
      }
      if (current?.dataUrl || current?.fallback) {
        setCacheEntry(key, { ...current, lowResCheckedAt: Date.now() });
      }
      if (faviconSource === FAVICON_SOURCES.google && getIconHorseUrl(linkSnapshot.url)) {
        const hasWorker = (() => {
          try {
            const cfg = getSyncConfig?.();
            return Boolean(cfg?.workerUrl && cfg?.apiCode);
          } catch {
            return false;
          }
        })();
        if (hasWorker) {
          fetchAndCache({ element, iconWrap, img, link: linkSnapshot }, true);
          return;
        }
        tryUpgradeWithIconHorse(
          { element, iconWrap, img },
          linkSnapshot,
          key,
          Math.min(img.naturalWidth, img.naturalHeight)
        );
        return;
      }
      fetchAndCache({ element, iconWrap, img, link: linkSnapshot }, true);
    };

    const entry = getCacheEntry(linkSnapshot.url);
    const cachedFromChrome =
      entry?.faviconSource === FAVICON_SOURCES.chrome || isChromeFaviconUrl(entry?.sourceUrl);
    // A new Google-source link must never inherit a low-resolution icon cached
    // from the browser's local `_favicon/` (old default or chromeFallback).
    const mustFetchGoogle = faviconSource === FAVICON_SOURCES.google && cachedFromChrome;
    // Curated domains (2026 Google Workspace gradient SVGs, GitHub light)
    // auto-refresh once when upgrading from older cache entries.
    const needsCuratedUpgrade =
      hasCurated && entry?.edgeVersion !== FAVICON_RESOLVER_VERSION;
    const ttl = Number.isFinite(entry?.ttl) ? entry.ttl : FAVICON_CACHE_TTL;
    const isFresh =
      !mustFetchGoogle &&
      !needsCuratedUpgrade &&
      entry &&
      Date.now() - (entry.updatedAt || 0) <= ttl &&
      (entry.dataUrl || entry.fallback || entry.chromeFallback);

    if (mustFetchGoogle) {
      showFallback(element, iconWrap, img, linkSnapshot.title);
    } else if (
      entry?.chromeFallback &&
      faviconSource === FAVICON_SOURCES.google &&
      supportsChromeFavicon()
    ) {
      if (img.dataset) img.dataset.chromeFallbackTried = '1';
      img.src = getFaviconUrl(linkSnapshot.url, FAVICON_SOURCES.chrome);
      iconWrap.appendChild(img);
    } else if (entry?.fallback) {
      showFallback(element, iconWrap, img, linkSnapshot.title);
    } else if (entry?.dataUrl) {
      // Paint cached data: icons eagerly & synchronously so they never blink
      // blank for a frame on tab open or after a background re-render.
      if (String(entry.dataUrl).startsWith('data:')) {
        img.loading = 'eager';
        img.decoding = 'sync';
      }
      img.src = entry.dataUrl;
      iconWrap.appendChild(img);
    } else {
      showFallback(element, iconWrap, img, linkSnapshot.title);
    }

    if (!isFresh) {
      queueIdleTask(() =>
        fetchAndCache({ element, iconWrap, img, link: linkSnapshot }, needsCuratedUpgrade)
      );
    }
  }

  return { attach };
}
