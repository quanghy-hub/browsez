import { STORAGE_KEYS } from '../../shared/constants/storage-keys.js';
import { getFaviconCacheKey } from '../../shared/utils/link-utils.js';
import { FAVICON_MAX_BYTES } from '../favicon-fetch.js';

// Favicon entries are stored one key per icon and written in small batches so
// a new icon never rewrites (or broadcasts to every open tab) the whole cache.
const FAVICON_WRITE_DELAY_MS = 400;
const FAVICON_GC_INTERVAL_MS = 1000 * 60 * 60 * 24;

function faviconStorageKey(key) {
  return STORAGE_KEYS.faviconEntryPrefix + key;
}

// Base64 expands FAVICON_MAX_BYTES by 4/3; add headroom for the data:image MIME prefix.
export const FAVICON_DATA_URL_MAX_LENGTH = Math.ceil((FAVICON_MAX_BYTES * 4) / 3) + 128;
const ALLOWED_FAVICON_MIME_TYPES = new Set([
  'png',
  'jpeg',
  'jpg',
  'webp',
  'gif',
  'ico',
  'x-icon',
  'vnd.microsoft.icon',
  'avif',
  'svg+xml'
]);

/**
 * The one validator for cached/external favicon entries: a bounded-size
 * image data URL (including SVG, which browsers isolate from scripts and
 * external fetches inside `<img>`) fetched from an http(s) source, or an
 * https URL.
 */
export function isRemoteFaviconEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  const dataUrl = entry.dataUrl;
  if (typeof dataUrl !== 'string' || !dataUrl || dataUrl.length > FAVICON_DATA_URL_MAX_LENGTH) {
    return false;
  }
  if (dataUrl.startsWith('https://')) {
    try {
      new URL(dataUrl);
      return true;
    } catch {
      return false;
    }
  }
  if (!dataUrl.toLowerCase().startsWith('data:image/')) return false;
  const mime = dataUrl.slice('data:image/'.length).split(/[;,]/)[0].trim().toLowerCase();
  if (!ALLOWED_FAVICON_MIME_TYPES.has(mime)) return false;
  try {
    const { protocol } = new URL(entry.sourceUrl);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

export const isValidFaviconEntry = isRemoteFaviconEntry;

/**
 * Legacy entries written before sourceUrl/size validation existed: an
 * image data URL (or https URL) of any stored length, or a fallback-only
 * entry. These were valid when written, so load must migrate/keep them
 * rather than permanently deleting them (mass purge + refetch loop).
 * Only truly malformed entries (no usable image, disallowed mime) drop.
 */
function isKeepableLegacyFaviconEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.fallback === true || entry.chromeFallback === true) return true;
  const dataUrl = entry.dataUrl;
  if (typeof dataUrl !== 'string' || !dataUrl) return false;
  if (dataUrl.startsWith('https://')) {
    try {
      new URL(dataUrl);
      return true;
    } catch {
      return false;
    }
  }
  if (!dataUrl.toLowerCase().startsWith('data:image/')) return false;
  const mime = dataUrl.slice('data:image/'.length).split(/[;,]/)[0].trim().toLowerCase();
  return ALLOWED_FAVICON_MIME_TYPES.has(mime);
}

function faviconStorage() {
  return globalThis.chrome?.storage?.local || null;
}

function storageLastError() {
  return globalThis.chrome?.runtime?.lastError?.message || '';
}

function entrySignature(entry) {
  if (!entry || typeof entry !== 'object') return '';
  return `${typeof entry.dataUrl === 'string' ? entry.dataUrl : ''}|${typeof entry.sourceUrl === 'string' ? entry.sourceUrl : ''}`;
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
    const storage = faviconStorage();
    return new Promise((resolve) => {
      if (!storage || typeof storage.get !== 'function') {
        this.faviconCache = {};
        resolve();
        return;
      }
      try {
        storage.get([STORAGE_KEYS.faviconCache, ...keys.map(faviconStorageKey)], (result) => {
          if (storageLastError() || !result) {
            this.faviconCache = {};
            resolve();
            return;
          }
          const cache = {};
          const stale = [];
          keys.forEach((key) => {
            const entry = result?.[faviconStorageKey(key)];
            if (!entry || typeof entry !== 'object') return;
            if (isRemoteFaviconEntry(entry) || isKeepableLegacyFaviconEntry(entry)) {
              cache[key] = entry;
            } else stale.push(faviconStorageKey(key));
          });
          if (stale.length) {
            try {
              storage.remove?.(stale);
            } catch {
              // Stale entries are dropped next load as well.
            }
          }
          const legacy = result?.[STORAGE_KEYS.faviconCache];
          if (legacy && typeof legacy === 'object') {
            this.migrateLegacyFaviconCache(legacy, cache, new Set(keys));
          }
          this.faviconCache = cache;
          resolve();
        });
      } catch {
        this.faviconCache = {};
        resolve();
      }
    });
  },

  migrateLegacyFaviconCache(legacy, cache, liveKeys) {
    const storage = faviconStorage();
    if (!storage) return;
    const entries = {};
    Object.entries(legacy).forEach(([key, entry]) => {
      if (!liveKeys.has(key) || !entry || typeof entry !== 'object') return;
      if (!isRemoteFaviconEntry(entry) && !isKeepableLegacyFaviconEntry(entry)) return;
      entries[faviconStorageKey(key)] = entry;
      if (!cache[key]) cache[key] = entry;
    });
    const removeLegacy = () => {
      try {
        storage.remove?.(STORAGE_KEYS.faviconCache);
      } catch {
        // Kept for the next load's migration retry.
      }
    };
    if (!Object.keys(entries).length) {
      removeLegacy();
      return;
    }
    // Write the per-icon keys and confirm the write landed BEFORE removing
    // the legacy blob; if the write fails the blob stays for a retry.
    try {
      storage.set(entries, () => {
        if (storageLastError()) return;
        removeLegacy();
      });
    } catch {
      // Legacy blob kept; entries are simply fetched again.
    }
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
    if (!this.dirtyFaviconKeys?.size) return;
    const storage = faviconStorage();
    if (!storage || typeof storage.set !== 'function') return;

    // Snapshot the batch; dirty keys are only dropped once the matching
    // write/removal is acknowledged without `lastError`, so a failed write
    // (other than quota cleanup) stays dirty for the next flush.
    const pending = new Map();
    this.dirtyFaviconKeys.forEach((key) => {
      const entry = this.faviconCache[key];
      pending.set(key, { entry, signature: entrySignature(entry) });
    });
    const clearFlushed = (keys) => {
      keys.forEach((key) => {
        const snapshot = pending.get(key);
        if (snapshot && entrySignature(this.faviconCache[key]) === snapshot.signature) {
          this.dirtyFaviconKeys.delete(key);
        }
      });
    };

    const updates = {};
    const removals = [];
    const updateKeys = [];
    pending.forEach(({ entry }, key) => {
      if (entry) {
        updates[faviconStorageKey(key)] = entry;
        updateKeys.push(key);
      } else removals.push(faviconStorageKey(key));
    });

    if (removals.length) {
      try {
        storage.remove(removals, () => {
          if (!storageLastError()) {
            clearFlushed([...pending.keys()].filter((key) => !updateKeys.includes(key)));
          }
        });
      } catch {
        // Keep the removal dirty for a later retry.
      }
    }
    if (updateKeys.length) {
      try {
        storage.set(updates, () => {
          const error = storageLastError();
          if (!error) {
            clearFlushed(updateKeys);
            return;
          }
          // Quota exceeded: drop icons of links that no longer exist.
          if (/quota/i.test(error)) this.collectFaviconGarbage({ force: true });
        });
      } catch {
        // Keep the updates dirty for a later retry.
      }
    }
    if (!removals.length && !updateKeys.length) clearFlushed([...pending.keys()]);
  },

  /** Returns a Promise<boolean>: true only when the removal was acknowledged. */
  clearFaviconCache() {
    this.faviconCache = {};
    this.dirtyFaviconKeys.clear();
    clearTimeout(this.faviconWriteTimer);
    this.faviconWriteTimer = null;
    const storage = faviconStorage();
    if (!storage || typeof storage.get !== 'function') return Promise.resolve(false);
    return new Promise((resolve) => {
      let settled = false;
      const done = (ok) => {
        if (!settled) {
          settled = true;
          resolve(ok === true);
        }
      };
      try {
        storage.get(null, (all) => {
          if (storageLastError() || !all) {
            done(false);
            return;
          }
          const keys = Object.keys(all).filter((key) =>
            key.startsWith(STORAGE_KEYS.faviconEntryPrefix)
          );
          const toRemove = [...keys, STORAGE_KEYS.faviconCache];
          try {
            if (typeof storage.remove !== 'function') {
              done(!keys.length);
              return;
            }
            storage.remove(toRemove, () => done(!storageLastError()));
          } catch {
            done(false);
          }
        });
      } catch {
        done(false);
      }
    });
  },

  /** Removes cached icons of deleted links; runs at most once a day unless forced. */
  collectFaviconGarbage({ force = false } = {}, done = () => {}) {
    const storage = faviconStorage();
    if (!storage || typeof storage.get !== 'function') {
      done();
      return;
    }
    try {
      storage.get([STORAGE_KEYS.faviconGcAt], (meta) => {
        if (storageLastError()) {
          done();
          return;
        }
        const lastRun = Number(meta?.[STORAGE_KEYS.faviconGcAt]) || 0;
        if (!force && Date.now() - lastRun < FAVICON_GC_INTERVAL_MS) {
          done();
          return;
        }

        try {
          storage.get(null, (all) => {
            if (storageLastError() || !all) {
              done();
              return;
            }
            const live = new Set(this.getFaviconKeysForLinks().map(faviconStorageKey));
            const stale = Object.keys(all).filter(
              (key) => key.startsWith(STORAGE_KEYS.faviconEntryPrefix) && !live.has(key)
            );
            const finish = () => {
              try {
                storage.set?.({ [STORAGE_KEYS.faviconGcAt]: Date.now() }, done);
              } catch {
                done();
              }
            };
            if (!stale.length) {
              finish();
              return;
            }
            // Re-check right before removing: a link added (or an entry
            // written by another tab) after the snapshot above must not be
            // collected. Intersect the snapshot's stale set with a fresh
            // read and the live set as it stands now.
            try {
              storage.get(null, (freshAll) => {
                if (storageLastError() || !freshAll) {
                  done();
                  return;
                }
                const liveNow = new Set(this.getFaviconKeysForLinks().map(faviconStorageKey));
                const confirmed = stale.filter(
                  (key) =>
                    Object.prototype.hasOwnProperty.call(freshAll, key) && !liveNow.has(key)
                );
                if (confirmed.length) storage.remove?.(confirmed, finish);
                else finish();
              });
            } catch {
              done();
            }
          });
        } catch {
          done();
        }
      });
    } catch {
      done();
    }
  }
};
