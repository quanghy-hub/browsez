import { SYNC_APP_ID } from './sync-api-endpoints.js';
import { isGroupAlive, mergeDeletedMaps } from '../shared/sync-core/tombstone.js';

export function buildExportData(state, baseRevision = null) {
  return {
    version: 1,
    appId: SYNC_APP_ID,
    profileId: state.profileId,
    baseRevision,
    links: state.links,
    groups: {
      list: state.groups.list,
      orderUpdatedAt: state.groups.orderUpdatedAt || 0
    },
    profile: {
      pinned: state.groups.pinned,
      selected: state.groups.selected,
      settings: state.settings
    },
    deletedMap: state.deletedMap || {},
    deletedGroupsMap: state.deletedGroupsMap || {},
    groupsCreatedMap: state.groupsCreatedMap || {}
  };
}

/**
 * Merges the remote state with local changes before pushing.
 *
 * - New links/groups from either side are added (additive merge).
 * - Shared links use last-write-wins by `updatedAt` so local edits are not lost.
 * - Order has its own clock (`orderUpdatedAt` on links and on the group list), so a
 *   reorder survives a conflict even though it does not touch the links' content.
 * - Deletions recorded in either `deletedMap` (tombstones) win unless the live
 *   copy on the other side was edited after the deletion.
 */
export function mergeLocalAddsIntoRemote(remote, localState) {
  const remoteLinks = Array.isArray(remote?.links) ? remote.links : [];
  const localLinks = Array.isArray(localState?.links) ? localState.links : [];
  const deletedMap = mergeDeletedMaps(remote?.deletedMap, localState?.deletedMap);
  const deletedGroupsMap = mergeDeletedMaps(remote?.deletedGroupsMap, localState?.deletedGroupsMap);
  const groupsCreatedMap = mergeDeletedMaps(remote?.groupsCreatedMap, localState?.groupsCreatedMap);

  const isDeleted = (link) => {
    const ts = deletedMap[link?._id];
    return ts != null && (!link?.updatedAt || ts >= link.updatedAt);
  };

  const isGroupDeleted = (groupName) =>
    !isGroupAlive(groupName, deletedGroupsMap, groupsCreatedMap);

  const remoteById = new Map(
    remoteLinks.filter((link) => link?._id && !isDeleted(link)).map((link) => [link._id, link])
  );
  const localById = new Map(
    localLinks.filter((link) => link?._id && !isDeleted(link)).map((link) => [link._id, link])
  );

  const mergedLinks = [];
  const mergedIds = new Set();

  for (const [id, remoteLink] of remoteById) {
    const localLink = localById.get(id);
    const localUpdatedAt = localLink?.updatedAt || 0;
    const remoteUpdatedAt = remoteLink.updatedAt || 0;
    const [winner, other] =
      localUpdatedAt > remoteUpdatedAt ? [localLink, remoteLink] : [remoteLink, localLink];
    // Content comes from the newer edit, the position within the same group from the newer reorder.
    const takeOtherOrder =
      other &&
      other.parent === winner.parent &&
      (other.orderUpdatedAt || 0) > (winner.orderUpdatedAt || 0);
    mergedLinks.push(
      takeOtherOrder
        ? { ...winner, order: other.order, orderUpdatedAt: other.orderUpdatedAt }
        : winner
    );
    mergedIds.add(id);
  }

  localById.forEach((link, id) => {
    if (!mergedIds.has(id)) {
      mergedLinks.push(link);
      mergedIds.add(id);
    }
  });

  // Tombstoned groups (deleted/renamed on any device) are dropped up front. The side whose group
  // order is newer goes first; groups only the other side has are appended.
  const remoteList = Array.isArray(remote?.groups?.list) ? remote.groups.list : [];
  const localList = Array.isArray(localState?.groups?.list) ? localState.groups.list : [];
  const localOrderAt = localState?.groups?.orderUpdatedAt || 0;
  const remoteOrderAt = remote?.groups?.orderUpdatedAt || 0;
  const [primaryList, secondaryList] =
    localOrderAt > remoteOrderAt ? [localList, remoteList] : [remoteList, localList];
  const mergedGroups = primaryList.filter(
    (groupName) => typeof groupName === 'string' && !isGroupDeleted(groupName)
  );
  const groupNames = new Set(mergedGroups);

  secondaryList.forEach((groupName) => {
    if (typeof groupName === 'string' && !groupNames.has(groupName) && !isGroupDeleted(groupName)) {
      mergedGroups.push(groupName);
      groupNames.add(groupName);
    }
  });

  mergedLinks.forEach((link) => {
    if (
      typeof link?.parent === 'string' &&
      !groupNames.has(link.parent) &&
      !isGroupDeleted(link.parent)
    ) {
      mergedGroups.push(link.parent);
      groupNames.add(link.parent);
    }
  });

  // A tombstoned group (deleted or renamed away elsewhere) is not rendered, so a link left
  // in one would be invisible and impossible to remove: re-home it to the first live group
  // with a fresh `updatedAt` so the move survives the next merge, or drop it if none is left.
  const liveGroups = new Set(mergedGroups);
  const now = Date.now();
  const groupMaxOrder = new Map();
  mergedLinks.forEach((link) => {
    const parent = typeof link?.parent === 'string' ? link.parent : '';
    if (!liveGroups.has(parent)) return;
    const nextOrder = Number.isFinite(Number(link.order)) ? Number(link.order) + 1 : 1;
    groupMaxOrder.set(parent, Math.max(groupMaxOrder.get(parent) || 0, nextOrder));
  });
  const homeGroup = mergedGroups[0];
  const orderUpdatedAt = Math.max(localOrderAt, remoteOrderAt);
  const liveLinks = [];
  mergedLinks.forEach((link) => {
    const parent = typeof link?.parent === 'string' ? link.parent : '';
    if (liveGroups.has(parent)) {
      liveLinks.push(link);
      return;
    }
    if (!homeGroup) return;
    const order = groupMaxOrder.get(homeGroup) || 0;
    groupMaxOrder.set(homeGroup, order + 1);
    liveLinks.push({
      ...link,
      parent: homeGroup,
      order,
      orderUpdatedAt: Math.max(link?.orderUpdatedAt || 0, now),
      updatedAt: Math.max(link?.updatedAt || 0, now)
    });
  });

  return {
    ...localState,
    links: liveLinks,
    groups: {
      ...(localState?.groups || {}),
      list: mergedGroups,
      orderUpdatedAt
    },
    deletedMap,
    deletedGroupsMap,
    groupsCreatedMap
  };
}

/**
 * Builds the state that makes a backup snapshot win everywhere ("Restore A/B"):
 * the snapshot replaces local data instead of being merged into it.
 *
 * Restored links get a fresh `updatedAt` so they beat any newer tombstone, every
 * link/group that is not in the snapshot (locally or in the cloud) gets a fresh
 * tombstone, and restored group names get a fresh creation stamp.
 *
 * @param {any} snapshot
 * @param {{ local?: any, cloud?: any, now?: number }} [options]
 */
export function buildRestoredState(snapshot, { local = {}, cloud = {}, now = Date.now() } = {}) {
  const source = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const links = (Array.isArray(source.links) ? source.links : [])
    .filter(
      (link) =>
        link &&
        typeof link === 'object' &&
        link._id &&
        typeof link.url === 'string' &&
        /^https?:\/\//i.test(link.url)
    )
    .map((link) => ({ ...link, updatedAt: now, orderUpdatedAt: now }));
  const keptIds = new Set(links.map((link) => link._id));

  const deletedMap = mergeDeletedMaps(source.deletedMap, local.deletedMap, cloud.deletedMap);
  keptIds.forEach((id) => delete deletedMap[id]);
  [local.links, cloud.links].forEach((list) => {
    (Array.isArray(list) ? list : []).forEach((link) => {
      if (link?._id && !keptIds.has(link._id)) deletedMap[link._id] = now;
    });
  });

  const groupList = (Array.isArray(source.groups?.list) ? source.groups.list : []).filter(
    (name) => typeof name === 'string' && name
  );
  links.forEach((link) => {
    if (typeof link.parent === 'string' && link.parent && !groupList.includes(link.parent)) {
      groupList.push(link.parent);
    }
  });
  const keptGroups = new Set(groupList);

  const deletedGroupsMap = mergeDeletedMaps(
    source.deletedGroupsMap,
    local.deletedGroupsMap,
    cloud.deletedGroupsMap
  );
  const groupsCreatedMap = mergeDeletedMaps(
    source.groupsCreatedMap,
    local.groupsCreatedMap,
    cloud.groupsCreatedMap
  );
  keptGroups.forEach((name) => {
    groupsCreatedMap[name] = Math.max(now, (deletedGroupsMap[name] || 0) + 1);
  });
  [local.groups?.list, cloud.groups?.list].forEach((list) => {
    (Array.isArray(list) ? list : []).forEach((name) => {
      if (typeof name === 'string' && name && !keptGroups.has(name)) {
        deletedGroupsMap[name] = Math.max(now, (groupsCreatedMap[name] || 0) + 1);
      }
    });
  });

  return {
    links,
    groups: { list: groupList, orderUpdatedAt: now },
    profiles: source.profiles && typeof source.profiles === 'object' ? source.profiles : {},
    deletedMap,
    deletedGroupsMap,
    groupsCreatedMap
  };
}
