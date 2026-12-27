// Tombstones must outlive the longest time a device can stay offline and still push its stale copy.
export const DELETED_MAP_TTL_MS = 1000 * 60 * 60 * 24 * 90; // 90 days, same as the worker

/**
 * Merges two deleted-link tombstones maps, keeping the newest timestamp per id.
 * Entries past the TTL are dropped here as well: a long-lived tab merges on every
 * change, so without pruning the map would keep every id it ever saw.
 *
 * Merges name → timestamp maps (group tombstones and group creation times) the
 * same way, keeping the newest timestamp per name and pruning old entries.
 * Entries at or before the prune boundary (`ts <= Date.now() - TTL`) are dropped.
 */
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isSafeKey(key) {
  return typeof key === 'string' && key.length > 0 && !UNSAFE_KEYS.has(key);
}

export const MAX_CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;

export function mergeDeletedMaps(...maps) {
  const now = Date.now();
  const pruneBefore = now - DELETED_MAP_TTL_MS;
  // Clamp here (not only at load/cloud normalization) so every direct merge
  // path persists sane stamps: a far-future tombstone would otherwise win
  // every merge on every device for years.
  const cap = now + MAX_CLOCK_SKEW_MS;
  const out = {};
  maps.forEach((map) => {
    if (!map || typeof map !== 'object' || Array.isArray(map)) return;
    Object.entries(map).forEach(([id, ts]) => {
      if (isSafeKey(id) && Number.isSafeInteger(ts) && ts > pruneBefore) {
        const prev = Object.hasOwn(out, id) ? out[id] : 0;
        out[id] = Math.min(Math.max(prev, ts), cap);
      }
    });
  });
  return out;
}

/**
 * A group name is alive unless its newest tombstone is at least as new as its
 * newest (re)creation. Lets a deleted/renamed-away name be used again.
 *
 * A group name stays alive unless its newest tombstone is at least as new as
 * its newest (re-)creation, so deleting or renaming a group away does not
 * block creating that name again later.
 */
function safeTimestamp(map, key) {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return 0;
  if (!Object.hasOwn(map, key)) return 0;
  const value = map[key];
  return Number.isFinite(value) ? value : 0;
}

export function isGroupAlive(groupName, deletedGroupsMap = {}, groupsCreatedMap = {}) {
  if (!isSafeKey(groupName)) return false;
  const deletedAt = safeTimestamp(deletedGroupsMap, groupName);
  if (!deletedAt) return true;
  const createdAt = safeTimestamp(groupsCreatedMap, groupName);
  return !(deletedAt >= createdAt);
}
