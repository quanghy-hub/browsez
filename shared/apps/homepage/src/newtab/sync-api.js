import {
  sanitizeHeaderValue,
  normalizeWorkerUrl,
  getEndpoints
} from '../shared/sync-core/client.js';

export const SYNC_APP_ID = 'homepage';
export const BACKUP_SLOTS = ['a', 'b'];

export { sanitizeHeaderValue, normalizeWorkerUrl };

export function getStateEndpoint(workerUrl) {
  return getEndpoints(workerUrl, SYNC_APP_ID).state;
}

export function getBackupEndpoint(workerUrl, slot) {
  return getEndpoints(workerUrl, SYNC_APP_ID).backup(slot);
}

export function getSyncHeaders(apiCode) {
  const token = sanitizeHeaderValue(apiCode);
  if (!token) return null;
  return {
    Authorization: 'Bearer ' + token,
    'Content-Type': 'application/json'
  };
}

export function buildConfiguredSync(workerUrl, apiCode) {
  if (!workerUrl) throw new Error('Please enter Worker URL first');
  const headers = getSyncHeaders(apiCode);
  if (!headers) throw new Error('Please enter API code first');
  const endpoint = getStateEndpoint(workerUrl);

  return { endpoint, headers };
}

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
 * Merges two deleted-link tombstones maps, keeping the newest timestamp per id.
 * Entries past the TTL are dropped here as well: a long-lived tab merges on every
 * change, so without pruning the map would keep every id it ever saw.
 */
export const DELETED_MAP_TTL_MS = 1000 * 60 * 60 * 24 * 90; // 90 days, same as the worker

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
 */
export function isGroupAlive(groupName, deletedGroupsMap = {}, groupsCreatedMap = {}) {
  const deletedAt = deletedGroupsMap?.[groupName];
  if (!deletedAt) return true;
  return !(deletedAt >= (groupsCreatedMap?.[groupName] || 0));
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
  const homeGroup = mergedGroups[0];
  const now = Date.now();
  const groupCounts = new Map();
  const liveLinks = [];
  mergedLinks.forEach((link) => {
    const parent = typeof link?.parent === 'string' ? link.parent : '';
    if (liveGroups.has(parent)) {
      groupCounts.set(parent, (groupCounts.get(parent) || 0) + 1);
      liveLinks.push(link);
      return;
    }
    if (!homeGroup) return;
    const order = groupCounts.get(homeGroup) || 0;
    groupCounts.set(homeGroup, order + 1);
    liveLinks.push({
      ...link,
      parent: homeGroup,
      order,
      updatedAt: Math.max(link?.updatedAt || 0, now)
    });
  });

  return {
    ...localState,
    links: liveLinks,
    groups: {
      ...(localState?.groups || {}),
      list: mergedGroups,
      orderUpdatedAt: Math.max(localOrderAt, remoteOrderAt)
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
 */
export function buildRestoredState(snapshot, { local = {}, cloud = {}, now = Date.now() } = {}) {
  const source = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const links = (Array.isArray(source.links) ? source.links : [])
    .filter((link) => link && typeof link === 'object' && link._id)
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

export async function verifyCloudflareSync(workerUrl, apiCode) {
  const { endpoint, headers } = buildConfiguredSync(workerUrl, apiCode);
  const res = await fetch(endpoint, {
    method: 'GET',
    headers
  });

  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function pullCloudflareState(workerUrl, apiCode) {
  const { endpoint, headers } = buildConfiguredSync(workerUrl, apiCode);
  const res = await fetch(endpoint, {
    method: 'GET',
    headers
  });

  if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  return res.json();
}

export async function pullCloudflareBackup(workerUrl, apiCode, slot) {
  const normalizedSlot = String(slot || '').toLowerCase();
  if (!BACKUP_SLOTS.includes(normalizedSlot)) {
    throw new Error('Invalid backup slot');
  }
  const endpoint = getBackupEndpoint(workerUrl, normalizedSlot);
  const headers = getSyncHeaders(apiCode);

  if (!workerUrl) throw new Error('Please enter Worker URL first');
  if (!headers) throw new Error('Please enter API code first');

  const res = await fetch(endpoint, {
    method: 'GET',
    headers
  });

  if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  return res.json();
}

export async function pushCloudflareBackup(workerUrl, apiCode, slot) {
  const normalizedSlot = String(slot || '').toLowerCase();
  if (!BACKUP_SLOTS.includes(normalizedSlot)) {
    throw new Error('Invalid backup slot');
  }
  const endpoint = getBackupEndpoint(workerUrl, normalizedSlot);
  const headers = getSyncHeaders(apiCode);

  if (!workerUrl) throw new Error('Please enter Worker URL first');
  if (!headers) throw new Error('Please enter API code first');

  const res = await fetch(endpoint, {
    method: 'PUT',
    headers
  });

  if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  return res.json();
}

export async function pushCloudflareState(workerUrl, apiCode, state, baseRevision = null) {
  const { endpoint, headers } = buildConfiguredSync(workerUrl, apiCode);
  const putState = async (revision, nextState = state) =>
    fetch(endpoint, {
      method: 'PUT',
      headers,
      body: JSON.stringify(buildExportData(nextState, revision))
    });
  const fetchLatestState = async () => {
    const latest = await fetch(endpoint, {
      method: 'GET',
      headers
    });
    if (!latest.ok) throw new Error(`HTTP ${latest.status}: ${latest.statusText}`);
    return latest.json();
  };

  if (!Number.isSafeInteger(baseRevision)) {
    const latestState = await fetchLatestState();
    const res = await putState(latestState.revision, mergeLocalAddsIntoRemote(latestState, state));
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return {
      ...(await res.json()),
      syncMerged: true
    };
  }

  let res = await putState(baseRevision);
  if (res.status === 409) {
    const latestState = await fetchLatestState();
    res = await putState(latestState.revision, mergeLocalAddsIntoRemote(latestState, state));
    if (res.status === 409) {
      return {
        ...latestState,
        syncConflict: true
      };
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return {
      ...(await res.json()),
      syncMerged: true
    };
  }

  if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  return res.json();
}
