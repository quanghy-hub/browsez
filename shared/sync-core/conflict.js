/**
 * Conflict Resolution & Tombstones Manager
 * Implements Last-Write-Wins (LWW) and deletion tombstone tracking.
 */

const DEFAULT_MAX_TOMBSTONE_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

/**
 * Normalizes a tombstones map, pruning timestamps older than maxAgeMs.
 *
 * @param {Record<string, number>} [rawMap]
 * @param {number} [maxAgeMs]
 * @param {number} [now]
 * @returns {Record<string, number>}
 */
export function normalizeTombstones(rawMap, maxAgeMs = DEFAULT_MAX_TOMBSTONE_AGE_MS, now = Date.now()) {
  if (!rawMap || typeof rawMap !== 'object') return {};
  const cleaned = {};
  const threshold = now - maxAgeMs;

  for (const [key, val] of Object.entries(rawMap)) {
    const timestamp = Number(val);
    if (!key || !Number.isFinite(timestamp)) continue;
    if (timestamp >= threshold && timestamp <= now + 60000) {
      cleaned[key] = timestamp;
    }
  }
  return cleaned;
}

/**
 * Merges two tombstone maps, keeping the newest deletion timestamp for each key.
 *
 * @param {Record<string, number>} mapA
 * @param {Record<string, number>} mapB
 * @param {number} [maxAgeMs]
 * @param {number} [now]
 * @returns {Record<string, number>}
 */
export function mergeTombstones(mapA = {}, mapB = {}, maxAgeMs, now) {
  const merged = { ...normalizeTombstones(mapA, maxAgeMs, now) };
  const cleanB = normalizeTombstones(mapB, maxAgeMs, now);

  for (const [key, timeB] of Object.entries(cleanB)) {
    if (!merged[key] || timeB > merged[key]) {
      merged[key] = timeB;
    }
  }
  return merged;
}

/**
 * Merges a collection of entities using Last-Write-Wins (LWW) and tombstones.
 *
 * Each entity must have an `id` and an `updated_at` (number timestamp).
 *
 * @template T
 * @param {T[]} localItems
 * @param {T[]} remoteItems
 * @param {Record<string, number>} tombstones
 * @param {number} [maxAgeMs]
 * @param {number} [now]
 * @returns {{ mergedItems: T[], updatedTombstones: Record<string, number> }}
 */
export function mergeCollectionsLWW(localItems = [], remoteItems = [], tombstones = {}, maxAgeMs, now) {
  const activeTombstones = { ...normalizeTombstones(tombstones, maxAgeMs, now) };
  /** @type {Map<string, T>} */
  const itemMap = new Map();

  // Process remote items first
  for (const item of remoteItems) {
    if (!item || !item.id) continue;
    const delTime = activeTombstones[item.id];
    const itemTime = item.updated_at || 0;

    if (delTime && itemTime <= delTime) {
      // Item was deleted remotely or previously
      continue;
    }
    itemMap.set(item.id, item);
  }

  // Process local items with LWW
  for (const item of localItems) {
    if (!item || !item.id) continue;
    const delTime = activeTombstones[item.id];
    const itemTime = item.updated_at || 0;

    if (delTime && itemTime <= delTime) {
      // Local item was deleted
      continue;
    }

    const existing = itemMap.get(item.id);
    if (!existing) {
      // Local item not on remote, keep it
      itemMap.set(item.id, item);
    } else {
      // Both exist: pick newest by updated_at
      const existingTime = existing.updated_at || 0;
      if (itemTime >= existingTime) {
        itemMap.set(item.id, item);
      }
    }
  }

  return {
    mergedItems: Array.from(itemMap.values()),
    updatedTombstones: activeTombstones,
  };
}
