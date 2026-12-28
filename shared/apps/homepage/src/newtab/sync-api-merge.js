import { SYNC_APP_ID } from './sync-api-endpoints.js';
import { isGroupAlive, mergeDeletedMaps } from '../shared/sync-core/tombstone.js';

const MAX_CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

// Choice: credentialed/whitespace URLs are kept, sanitized — credentials
// stripped (never synced) and the URL re-encoded — rather than silently
// dropped on export/merge while another device resurrects them. Only
// non-http(s)/unparseable URLs are dropped, and callers below tombstone
// those ids so the drop propagates consistently instead of looping.
function sanitizeHttpUrl(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
      return null;
    }
    const hadCredentials = !!(parsed.username || parsed.password);
    if (hadCredentials) {
      parsed.username = '';
      parsed.password = '';
    }
    // eslint-disable-next-line no-control-regex
    const needsRewrite = hadCredentials || /[\s\u0000-\u001F\u007F]/.test(trimmed);
    return needsRewrite ? parsed.href : trimmed;
  } catch {
    return null;
  }
}

function linkIdKey(id) {
  // Legacy numeric ids tombstone under their string form, mirroring
  // sanitizeMergeLinks (which stringifies finite numeric ids for valid
  // links); otherwise a numeric-id invalid link is dropped on every merge
  // but its tombstone never propagates and stale devices keep it.
  if (typeof id === 'string' && id) return id;
  if (typeof id === 'number' && Number.isFinite(id)) return String(id);
  return null;
}

function droppedLinkTombstones(lists, validIds, now, cap) {
  const out = {};
  lists.forEach((list) => {
    (Array.isArray(list) ? list : []).forEach((link) => {
      if (!isPlainObject(link)) return;
      const id = linkIdKey(link._id);
      if (!id || validIds.has(id)) return;
      if (sanitizeHttpUrl(link.url) !== null) return;
      const ts = Number.isFinite(link.updatedAt) ? Math.max(now, link.updatedAt) : now;
      out[id] = Math.min(ts, cap);
    });
  });
  return out;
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
    const safeUrl = isPlainObject(link) ? sanitizeHttpUrl(link.url) : null;
    if (!isPlainObject(link) || safeUrl === null) return;
    if (safeUrl !== link.url) link = { ...link, url: safeUrl };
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
    // Credentialed/whitespace URLs are exported sanitized (see
    // sanitizeHttpUrl); only non-http(s)/malformed URLs are dropped, and
    // those ids are tombstoned below so the drop propagates everywhere.
    links: (Array.isArray(safeState.links) ? safeState.links : [])
      .filter((link) => isPlainObject(link) && sanitizeHttpUrl(link.url) !== null)
      .map((link) => {
        const rest = { ...link, url: sanitizeHttpUrl(link.url) };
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
    deletedMap: (() => {
      const validIds = new Set(
        (Array.isArray(safeState.links) ? safeState.links : [])
          .filter((l) => isPlainObject(l) && sanitizeHttpUrl(l.url) !== null)
          .map((l) => linkIdKey(l._id))
          .filter(Boolean)
      );
      const now = Date.now();
      return {
        ...safeMap(safeState.deletedMap),
        ...droppedLinkTombstones([safeState.links], validIds, now, now + MAX_CLOCK_SKEW_MS)
      };
    })(),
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
  // Links dropped for unusable URLs (non-http(s)/malformed) get tombstones
  // here so the drop wins on every device instead of resurrecting from a
  // stale copy; ids still present as valid links are never tombstoned.
  {
    const validIds = new Set(
      [...remoteLinks, ...localLinks].map((l) => l._id).filter((id) => typeof id === 'string' && id)
    );
    Object.assign(
      deletedMap,
      droppedLinkTombstones([remote?.links, localState?.links], validIds, now, cap)
    );
  }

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
  // Retained defensively for payloads that do carry a settings clock, but
  // remote refs are validated and cloned before assignment — never assign
  // untrusted remote objects (or arrays masquerading as settings) by ref.
  if (remoteSettingsWin && isPlainObject(remote)) {
    if (isPlainObject(remote.settings)) result.settings = { ...remote.settings };
    if (isPlainObject(remote.profiles)) {
      const clonedProfiles = {};
      Object.entries(remote.profiles).forEach(([id, profile]) => {
        if (!id || id === '__proto__' || id === 'constructor' || id === 'prototype') return;
        if (isPlainObject(profile)) clonedProfiles[id] = { ...profile };
      });
      result.profiles = clonedProfiles;
    }
    if (Number.isFinite(remote.settingsUpdatedAt)) {
      result.settingsUpdatedAt = remote.settingsUpdatedAt;
    }
    if (Number.isFinite(remote.profileUpdatedAt)) {
      result.profileUpdatedAt = remote.profileUpdatedAt;
    }
    if (isPlainObject(remote.groups)) {
      if (Array.isArray(remote.groups.pinned)) {
        result.groups.pinned = remote.groups.pinned.filter((g) => typeof g === 'string');
      }
      if (typeof remote.groups.selected === 'string') {
        result.groups.selected = remote.groups.selected;
      }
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
  const baseNow = Number.isFinite(now) ? now : Date.now();
  // Tombstones stamped at plain `now` lose to a future-dated copy of the
  // same link (clock skew): isDeleted needs ts >= updatedAt, so a local/
  // cloud link stamped ahead of the restoring clock would resurrect at the
  // next merge. Raise effectiveNow to the newest deletedAt/updatedAt seen
  // on any side (capped at now + MAX_CLOCK_SKEW_MS, the same clamp merges
  // apply) so restored tombstones actually win.
  let newestSeen = baseNow;
  const noteTimestamp = (value) => {
    if (Number.isFinite(value) && value > newestSeen) newestSeen = value;
  };
  [snapshot, local, cloud].forEach((side) => {
    const safeSide = isPlainObject(side) ? side : {};
    if (isPlainObject(safeSide.deletedMap)) {
      Object.values(safeSide.deletedMap).forEach(noteTimestamp);
    }
    (Array.isArray(safeSide.links) ? safeSide.links : []).forEach((link) => {
      if (isPlainObject(link)) noteTimestamp(link.updatedAt);
    });
  });
  const effectiveNow = Math.min(newestSeen, baseNow + MAX_CLOCK_SKEW_MS);
  const source = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const safeLocal = isPlainObject(local) ? local : {};
  const safeCloud = isPlainObject(cloud) ? cloud : {};
  const links = (Array.isArray(source.links) ? source.links : [])
    .filter(
      (link) =>
        isPlainObject(link) &&
        ((typeof link._id === 'string' && link._id) ||
          (typeof link._id === 'number' && Number.isFinite(link._id))) &&
        sanitizeHttpUrl(link.url) !== null
    )
    .map((link) => ({
      ...link,
      url: sanitizeHttpUrl(link.url),
      updatedAt: effectiveNow,
      orderUpdatedAt: effectiveNow
    }));
  const keptIds = new Set(links.map((link) => link._id));

  const deletedMap = mergeDeletedMaps(
    source.deletedMap,
    safeLocal.deletedMap,
    safeCloud.deletedMap
  );
  keptIds.forEach((id) => delete deletedMap[id]);
  // Snapshot links dropped as unusable are tombstoned too (not just local/
  // cloud links absent below), so they cannot resurrect from a stale copy.
  (Array.isArray(source.links) ? source.links : []).forEach((link) => {
    if (!link?._id || keptIds.has(link._id)) return;
    if (sanitizeHttpUrl(link.url) === null) deletedMap[link._id] = effectiveNow;
  });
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
