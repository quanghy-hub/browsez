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
export function mergeDeletedMaps(...maps) {
  const pruneBefore = Date.now() - DELETED_MAP_TTL_MS;
  const out = {};
  maps.forEach((map) => {
    Object.entries(map && typeof map === 'object' ? map : {}).forEach(([id, ts]) => {
      if (id && Number.isSafeInteger(ts) && ts > pruneBefore) {
        out[id] = Math.max(out[id] || 0, ts);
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
export function isGroupAlive(groupName, deletedGroupsMap = {}, groupsCreatedMap = {}) {
  const deletedAt = deletedGroupsMap?.[groupName];
  if (!deletedAt) return true;
  return !(deletedAt >= (groupsCreatedMap?.[groupName] || 0));
}
