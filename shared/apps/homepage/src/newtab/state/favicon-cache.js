import { STORAGE_KEYS } from '../../shared/constants/storage-keys.js';
import { getFaviconCacheKey, supportsChromeFavicon } from '../../shared/utils/link-utils.js';

// Favicon entries are stored one key per icon and written in small batches so
// a new icon never rewrites (or broadcasts to every open tab) the whole cache.
const FAVICON_WRITE_DELAY_MS = 400;
const FAVICON_GC_INTERVAL_MS = 1000 * 60 * 60 * 24;

function faviconStorageKey(key) {
  return STORAGE_KEYS.faviconEntryPrefix + key;
}

// Firefox (no `_favicon/` endpoint, host permissions optional) may have cached a remote Google URL
// it could not read; drop those so they are fetched again. Never match generic 16x16 PNG headers.
function isStaleFirefoxFavicon(entry) {
  if (supportsChromeFavicon()) return false;
  return (
    typeof entry?.dataUrl === 'string' && entry.dataUrl.includes('google.com/s2/favicons')
  );
}

export const faviconCacheMethods = {
  getFaviconKeysForLinks() {
    return [...new Set(this.links.map((link) => getFaviconCacheKey(link.url)).filter(Boolean))];
  },

  /**
   * Loads only the favicon entries of the current links (one storage key per
   * icon) and migrates the legacy single-blob cache once.
   */
  loadFaviconCache() {
    const keys = this.getFaviconKeysForLinks();
    return new Promise((resolve) => {
      chrome.storage.local.get(
        [STORAGE_KEYS.faviconCache, ...keys.map(faviconStorageKey)],
        (result) => {
          if (chrome.runtime?.lastError || !result) {
            this.faviconCache = {};
            resolve();
            return;
          }
          const cache = {};
          const stale = [];
          keys.forEach((key) => {
            const entry = result?.[faviconStorageKey(key)];
            if (!entry || typeof entry !== 'object') return;
            if (isStaleFirefoxFavicon(entry)) stale.push(faviconStorageKey(key));
            else cache[key] = entry;
          });
          if (stale.length) chrome.storage.local.remove(stale);
          const legacy = result?.[STORAGE_KEYS.faviconCache];
          if (legacy && typeof legacy === 'object') {
            this.migrateLegacyFaviconCache(legacy, cache, new Set(keys));
          }
          this.faviconCache = cache;
          resolve();
        }
      );
    });
  },

  migrateLegacyFaviconCache(legacy, cache, liveKeys) {
    const entries = {};
    Object.entries(legacy).forEach(([key, entry]) => {
      if (!liveKeys.has(key) || !entry || typeof entry !== 'object') return;
      if (isStaleFirefoxFavicon(entry)) return;
      entries[faviconStorageKey(key)] = entry;
      if (!cache[key]) cache[key] = entry;
    });
    // Drop the blob first so the copy never needs twice the quota; entries that
    // fail to land are simply fetched again.
    chrome.storage.local.remove(STORAGE_KEYS.faviconCache, () => {
      if (Object.keys(entries).length) chrome.storage.local.set(entries);
    });
  },

  /** Queues a batched write of one favicon entry (or of every entry if no key). */
  persistFaviconCache(key) {
    if (key) this.dirtyFaviconKeys.add(key);
    else Object.keys(this.faviconCache).forEach((cacheKey) => this.dirtyFaviconKeys.add(cacheKey));
    if (this.faviconWriteTimer) return;
    this.faviconWriteTimer = setTimeout(() => this.flushFaviconWrites(), FAVICON_WRITE_DELAY_MS);
  },

  flushFaviconWrites() {
    clearTimeout(this.faviconWriteTimer);
    this.faviconWriteTimer = null;
    if (!this.dirtyFaviconKeys.size) return;

    const updates = {};
    const removals = [];
    this.dirtyFaviconKeys.forEach((key) => {
      const entry = this.faviconCache[key];
      if (entry) updates[faviconStorageKey(key)] = entry;
      else removals.push(faviconStorageKey(key));
    });
    this.dirtyFaviconKeys.clear();

    if (removals.length) chrome.storage.local.remove(removals);
    if (Object.keys(updates).length) {
      chrome.storage.local.set(updates, () => {
        // Quota exceeded: drop icons of links that no longer exist.
        if (chrome.runtime?.lastError) this.collectFaviconGarbage({ force: true });
      });
    }
  },

  clearFaviconCache() {
    this.faviconCache = {};
    this.dirtyFaviconKeys.clear();
    clearTimeout(this.faviconWriteTimer);
    this.faviconWriteTimer = null;
    chrome.storage.local.get(null, (all) => {
      if (chrome.runtime?.lastError || !all) return;
      const keys = Object.keys(all).filter((key) =>
        key.startsWith(STORAGE_KEYS.faviconEntryPrefix)
      );
      chrome.storage.local.remove([...keys, STORAGE_KEYS.faviconCache]);
    });
  },

  /** Removes cached icons of deleted links; runs at most once a day unless forced. */
  collectFaviconGarbage({ force = false } = {}, done = () => {}) {
    chrome.storage.local.get([STORAGE_KEYS.faviconGcAt], (meta) => {
      if (chrome.runtime?.lastError) {
        done();
        return;
      }
      const lastRun = Number(meta?.[STORAGE_KEYS.faviconGcAt]) || 0;
      if (!force && Date.now() - lastRun < FAVICON_GC_INTERVAL_MS) {
        done();
        return;
      }

      chrome.storage.local.get(null, (all) => {
        if (chrome.runtime?.lastError || !all) {
          done();
          return;
        }
        const live = new Set(this.getFaviconKeysForLinks().map(faviconStorageKey));
        const stale = Object.keys(all).filter(
          (key) => key.startsWith(STORAGE_KEYS.faviconEntryPrefix) && !live.has(key)
        );
        const finish = () =>
          chrome.storage.local.set({ [STORAGE_KEYS.faviconGcAt]: Date.now() }, done);
        if (stale.length) chrome.storage.local.remove(stale, finish);
        else finish();
      });
    });
  }
};
