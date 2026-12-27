import { SYNC_APP_ID } from './sync-api-endpoints.js';
import { isGroupAlive, mergeDeletedMaps } from '../shared/sync-core/tombstone.js';

const MAX_CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isSafeHttpUrl(value) {
  // eslint-disable-next-line no-control-regex
  if (typeof value !== 'string' || !value || /[\s\u0000-\u001F\u007F]/.test(value)) return false;
  try {
    const parsed = new URL(value);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      !parsed.username &&
      !parsed.password &&
      Boolean(parsed.hostname)
    );
  } catch {
    return false;
  }
}

function clampTimestamp(value, cap) {
  return Number.isFinite(value) && value > cap ? cap : value;
}

function clampMapTimestamps(map, cap) {
  const out = {};
  Object.entries(map).forEach(([key, ts]) => {
    out[key] = clampTimestamp(ts, cap);
  });
  return out;
}

function clampLinkTimestamps(link, cap) {
  let out = link;
  ['updatedAt', 'orderUpdatedAt'].forEach((field) => {
    const value = link?.[field];
    if (Number.isFinite(value) && value > cap) {
      if (out === link) out = { ...link };
      out[field] = cap;
    }
  });
  return out;
}

function deterministicFallbackId(link) {
  const raw = [
    typeof link.parent === 'string' ? link.parent : '',
    typeof link.url === 'string' ? link.url : '',
    typeof link.title === 'string' ? link.title : '',
    link.order != null ? String(link.order) : ''
  ].join('\u001f');
  let hash = 5381;
  for (let i = 0; i < raw.length; i += 1) {
    hash = ((hash << 5) + hash + raw.charCodeAt(i)) >>> 0;
  }
  return `idless-${hash.toString(36)}`;
}

function sanitizeMergeLinks(links) {
  const list = Array.isArray(links) ? links : [];
  const fallbackCounts = new Map();
  const out = [];
  list.forEach((link) => {
    if (!isPlainObject(link) || !isSafeHttpUrl(link.url)) return;
    if (typeof link._id === 'string' && link._id) {
      out.push(link);
      return;
    }
    if (link._id != null && link._id !== '' && typeof link._id !== 'object') {
      // Preserve non-string scalar ids as-is (legacy data); only truly id-less
      // links (absent/empty/object ids) get a deterministic fallback id.
      if (typeof link._id === 'number' && Number.isFinite(link._id)) {
        out.push({ ...link, _id: String(link._id) });
        return;
      }
      if (typeof link._id === 'string') {
        out.push(link);
        return;
      }
    }
    const baseId = deterministicFallbackId(link);
    const occurrence = (fallbackCounts.get(baseId) || 0) + 1;
    fallbackCounts.set(baseId, occurrence);
    out.push({ ...link, _id: occurrence > 1 ? `${baseId}-${occurrence}` : baseId });
  });
  return out;
}

function settingsUpdatedAt(state) {
  if (!isPlainObject(state)) return null;
  const candidates = [
    state.settingsUpdatedAt,
    isPlainObject(state.settings) ? state.settings.settingsUpdatedAt : undefined,
    state.profileUpdatedAt,
    isPlainObject(state.profile) ? state.profile.settingsUpdatedAt : undefined
  ];
  if (isPlainObject(state.profiles) && typeof state.profileId === 'string') {
    const entry = state.profiles[state.profileId];
    if (isPlainObject(entry)) candidates.push(entry.settingsUpdatedAt, entry.updatedAt);
  }
  for (const candidate of candidates) {
    if (Number.isFinite(candidate)) return candidate;
  }
  return null;
}

function safeMap(value) {
  return isPlainObject(value) ? { ...value } : {};
}

export function buildExportData(state, baseRevision = null) {
  const safeState = isPlainObject(state) ? state : {};
  const groups = isPlainObject(safeState.groups) ? safeState.groups : {};
  return {
    version: 1,
    appId: SYNC_APP_ID,
    profileId: safeState.profileId,
    baseRevision,
    // Omit derived faviconUrl (browser-specific); each client rebuilds it from faviconSource.
    // Drop non-http(s), credentialed, or malformed URLs instead of exporting them.
    links: (Array.isArray(safeState.links) ? safeState.links : [])
      .filter((link) => isPlainObject(link) && isSafeHttpUrl(link.url))
      .map((link) => {
        const rest = { ...link };
        delete rest.faviconUrl;
        return rest;
      }),
    groups: {
      list: Array.isArray(groups.list) ? [...groups.list] : [],
      orderUpdatedAt: groups.orderUpdatedAt || 0
    },
    profile: {
      pinned: groups.pinned,
      selected: groups.selected,
      settings: isPlainObject(safeState.settings) ? safeState.settings : {}
    },
    deletedMap: safeMap(safeState.deletedMap),
    deletedGroupsMap: safeMap(safeState.deletedGroupsMap),
    groupsCreatedMap: safeMap(safeState.groupsCreatedMap)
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
  const now = Date.now();
  const cap = now + MAX_CLOCK_SKEW_MS;
  const remoteLinks = sanitizeMergeLinks(remote?.links);
  const localLinks = sanitizeMergeLinks(localState?.links);
  const deletedMap = clampMapTimestamps(
    mergeDeletedMaps(remote?.deletedMap, localState?.deletedMap),
    cap
  );
  const deletedGroupsMap = clampMapTimestamps(
    mergeDeletedMaps(remote?.deletedGroupsMap, localState?.deletedGroupsMap),
    cap
  );
  const groupsCreatedMap = clampMapTimestamps(
    mergeDeletedMaps(remote?.groupsCreatedMap, localState?.groupsCreatedMap),
    cap
  );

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
      clampLinkTimestamps(
        takeOtherOrder
          ? { ...winner, order: other.order, orderUpdatedAt: other.orderUpdatedAt }
          : winner,
        cap
      )
    );
    mergedIds.add(id);
  }

  localById.forEach((link, id) => {
    if (!mergedIds.has(id)) {
      mergedLinks.push(clampLinkTimestamps(link, cap));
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
  const groupMaxOrder = new Map();
  mergedLinks.forEach((link) => {
    const parent = typeof link?.parent === 'string' ? link.parent : '';
    if (!liveGroups.has(parent)) return;
    const nextOrder = Number.isFinite(Number(link.order)) ? Number(link.order) + 1 : 1;
    groupMaxOrder.set(parent, Math.max(groupMaxOrder.get(parent) || 0, nextOrder));
  });
  const homeGroup = mergedGroups[0];
  const orderUpdatedAt = clampTimestamp(Math.max(localOrderAt, remoteOrderAt), cap);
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
      orderUpdatedAt: clampTimestamp(Math.max(link?.orderUpdatedAt || 0, now), cap),
      updatedAt: clampTimestamp(Math.max(link?.updatedAt || 0, now), cap)
    });
  });

  const localBase = isPlainObject(localState) ? localState : {};
  const result = {
    ...localBase,
    links: liveLinks,
    groups: {
      ...(isPlainObject(localBase.groups) ? localBase.groups : {}),
      list: mergedGroups,
      orderUpdatedAt
    },
    deletedMap,
    deletedGroupsMap,
    groupsCreatedMap
  };

  // Settings/profile LWW: remote only overrides local when its settings clock
  // is strictly newer. When either side has no clock, fall back to the prior
  // behaviour (local wins) unless only the remote side carries a clock.
  const localSettingsAt = settingsUpdatedAt(localState);
  const remoteSettingsAt = settingsUpdatedAt(remote);
  const remoteSettingsWin =
    remoteSettingsAt !== null && (localSettingsAt === null || remoteSettingsAt > localSettingsAt);
  if (remoteSettingsWin && isPlainObject(remote)) {
    if ('settings' in remote) result.settings = remote.settings;
    if (isPlainObject(remote.profiles)) result.profiles = remote.profiles;
    if (remote.settingsUpdatedAt !== undefined) {
      result.settingsUpdatedAt = remote.settingsUpdatedAt;
    }
    if (remote.profileUpdatedAt !== undefined) {
      result.profileUpdatedAt = remote.profileUpdatedAt;
    }
    if (isPlainObject(remote.groups)) {
      if ('pinned' in remote.groups) result.groups.pinned = remote.groups.pinned;
      if ('selected' in remote.groups) result.groups.selected = remote.groups.selected;
    }
  }

  return result;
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
  const effectiveNow = Number.isFinite(now) ? now : Date.now();
  const source = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const safeLocal = isPlainObject(local) ? local : {};
  const safeCloud = isPlainObject(cloud) ? cloud : {};
  const links = (Array.isArray(source.links) ? source.links : [])
    .filter(
      (link) =>
        isPlainObject(link) &&
        ((typeof link._id === 'string' && link._id) ||
          (typeof link._id === 'number' && Number.isFinite(link._id))) &&
        isSafeHttpUrl(link.url)
    )
    .map((link) => ({ ...link, updatedAt: effectiveNow, orderUpdatedAt: effectiveNow }));
  const keptIds = new Set(links.map((link) => link._id));

  const deletedMap = mergeDeletedMaps(source.deletedMap, safeLocal.deletedMap, safeCloud.deletedMap);
  keptIds.forEach((id) => delete deletedMap[id]);
  [safeLocal.links, safeCloud.links].forEach((list) => {
    (Array.isArray(list) ? list : []).forEach((link) => {
      if (link?._id && !keptIds.has(link._id)) deletedMap[link._id] = effectiveNow;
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
    safeLocal.deletedGroupsMap,
    safeCloud.deletedGroupsMap
  );
  const groupsCreatedMap = mergeDeletedMaps(
    source.groupsCreatedMap,
    safeLocal.groupsCreatedMap,
    safeCloud.groupsCreatedMap
  );
  keptGroups.forEach((name) => {
    groupsCreatedMap[name] = Math.max(effectiveNow, (deletedGroupsMap[name] || 0) + 1);
  });
  [safeLocal.groups?.list, safeCloud.groups?.list].forEach((list) => {
    (Array.isArray(list) ? list : []).forEach((name) => {
      if (typeof name === 'string' && name && !keptGroups.has(name)) {
        deletedGroupsMap[name] = Math.max(effectiveNow, (groupsCreatedMap[name] || 0) + 1);
      }
    });
  });

  return {
    links,
    groups: { list: groupList, orderUpdatedAt: effectiveNow },
    profiles:
      source.profiles && typeof source.profiles === 'object' && !Array.isArray(source.profiles)
        ? source.profiles
        : {},
    deletedMap,
    deletedGroupsMap,
    groupsCreatedMap
  };
}
