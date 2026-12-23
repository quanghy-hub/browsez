import {
  DEFAULT_GROUPS,
  DEFAULT_LINKS,
  DEFAULT_PROFILE_ID,
  DEFAULT_PROFILES,
  DEFAULT_SETTINGS
} from '../shared/constants/home-defaults.js';
import { STORAGE_KEYS } from '../shared/constants/storage-keys.js';
import { deepClone } from '../shared/utils/clone.js';
import {
  getDefaultFaviconUrl,
  getFaviconUrl,
  isHttpUrl,
  normalizeFaviconSource
} from '../shared/utils/link-utils.js';
import {
  DELETED_MAP_TTL_MS,
  isGroupAlive,
  mergeDeletedMaps,
  mergeLocalAddsIntoRemote
} from './sync-api.js';

// Re-exported for the load path below (and for callers that always used this module).
// Both prune stale tombstones with the same TTL as the worker.
export { DELETED_MAP_TTL_MS, mergeDeletedMaps };

export function normalizeSettings(settings) {
  const iconSize = Number(settings?.iconSize);
  return {
    iconSize: Number.isFinite(iconSize) ? iconSize : DEFAULT_SETTINGS.iconSize
  };
}

const UNSAFE_MAP_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function normalizeDeletedMap(value, now = Date.now()) {
  const out = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  Object.entries(value).forEach(([id, ts]) => {
    if (
      id &&
      !UNSAFE_MAP_KEYS.has(id) &&
      Number.isSafeInteger(ts) &&
      ts > now - DELETED_MAP_TTL_MS
    ) {
      out[id] = ts;
    }
  });
  return out;
}

/**
 * Union of two link lists by `_id`: the newer `updatedAt` wins, links only one
 * side has are kept, and tombstones stay authoritative so a link deleted on
 * either side is never resurrected by a save or by another tab's write.
 */
export function mergeLinkLists(localLinks, otherLinks, deletedMap = {}) {
  const hasId = (link) => !!link?._id;
  // A link without an id cannot be matched across lists; keep the local one as it is
  // instead of dropping user data.
  const idless = (Array.isArray(localLinks) ? localLinks : []).filter(
    (link) => link && !link._id
  );
  const merged = mergeLocalAddsIntoRemote(
    { links: (Array.isArray(otherLinks) ? otherLinks : []).filter(hasId), deletedMap },
    { links: (Array.isArray(localLinks) ? localLinks : []).filter(hasId), deletedMap }
  ).links;
  const links = normalizeLinks(idless.length ? [...merged, ...idless] : merged);
  return links;
}

export function normalizeLinks(links) {
  if (!Array.isArray(links)) return [];
  return links
    .filter((link) => link && typeof link === 'object' && isHttpUrl(link.url))
    .map((link) => {
      const faviconSource = normalizeFaviconSource(link.faviconSource);
      const normalized = {
        ...link,
        title: typeof link.title === 'string' ? link.title : '',
        parent: typeof link.parent === 'string' ? link.parent : '',
        faviconSource,
        faviconUrl: getFaviconUrl(link.url, faviconSource) || getDefaultFaviconUrl(link.url)
      };
      if (link.order !== undefined && !Number.isFinite(Number(link.order))) {
        delete normalized.order;
      }
      return normalized;
    });
}

function normalizePinned(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string' && value) return [value];
  return deepClone(DEFAULT_GROUPS.pinned);
}

function normalizeSelected(value, list, pinned) {
  if (typeof value === 'string' && list.includes(value)) return value;
  return list.find((g) => !pinned.includes(g)) || list[0] || '';
}

export function normalizeProfile(
  profile,
  fallbackGroups = DEFAULT_GROUPS,
  fallbackSettings = DEFAULT_SETTINGS
) {
  const source = profile && typeof profile === 'object' ? profile : {};
  const groupList = Array.isArray(fallbackGroups?.list) ? fallbackGroups.list : DEFAULT_GROUPS.list;
  const fallbackPinned = Array.isArray(fallbackGroups?.pinned)
    ? fallbackGroups.pinned
    : DEFAULT_GROUPS.pinned;
  const pinned = normalizePinned(source.pinned ?? fallbackPinned).filter((g) =>
    groupList.includes(g)
  );
  const safePinned = pinned.length
    ? pinned
    : deepClone(fallbackPinned).filter((g) => groupList.includes(g));

  return {
    pinned: safePinned,
    selected: normalizeSelected(source.selected ?? fallbackGroups?.selected, groupList, safePinned),
    settings: normalizeSettings(Object.assign({}, fallbackSettings || {}, source.settings || {}))
  };
}

export function getProfileFromState(state) {
  return normalizeProfile(
    {
      pinned: state.groups.pinned,
      selected: state.groups.selected,
      settings: state.settings
    },
    state.groups,
    state.settings
  );
}

export function loadAppData(state) {
  return new Promise((resolve) => {
    chrome.storage.local.get(
      [
        STORAGE_KEYS.links,
        STORAGE_KEYS.groups,
        STORAGE_KEYS.settings,
        STORAGE_KEYS.profiles,
        STORAGE_KEYS.syncProfile,
        STORAGE_KEYS.deletedMap,
        STORAGE_KEYS.deletedGroupsMap,
        STORAGE_KEYS.groupsCreatedMap
      ],
      (rawResult) => {
        const result =
          !globalThis.chrome?.runtime?.lastError && rawResult && typeof rawResult === 'object'
            ? rawResult
            : {};
        state.profileId = result[STORAGE_KEYS.syncProfile] || DEFAULT_PROFILE_ID;
        state.deletedMap = normalizeDeletedMap(result[STORAGE_KEYS.deletedMap]);
        state.deletedGroupsMap = normalizeDeletedMap(result[STORAGE_KEYS.deletedGroupsMap]);
        // Same TTL as tombstones: a creation stamp only matters while a tombstone
        // for that name exists, and both expire together.
        state.groupsCreatedMap = normalizeDeletedMap(result[STORAGE_KEYS.groupsCreatedMap]);

        // Starter links only on a fresh install: a user who deleted every link keeps an empty page.
        const storedLinks = result[STORAGE_KEYS.links];
        const hasSavedData =
          Array.isArray(storedLinks) && (storedLinks.length > 0 || !!result[STORAGE_KEYS.groups]);
        if (hasSavedData) {
          state.links = normalizeLinks(storedLinks);
          state.groups = result[STORAGE_KEYS.groups] || deepClone(DEFAULT_GROUPS);
          if (typeof state.groups.pinned === 'string') {
            state.groups.pinned = [state.groups.pinned];
          }
        } else {
          state.links = normalizeLinks(deepClone(DEFAULT_LINKS));
          state.groups = deepClone(DEFAULT_GROUPS);
        }

        state.settings = normalizeSettings(result[STORAGE_KEYS.settings]);
        const savedProfiles = result[STORAGE_KEYS.profiles] || {};
        state.profiles = Object.assign(deepClone(DEFAULT_PROFILES), savedProfiles);

        const activeProfile = normalizeProfile(
          savedProfiles[state.profileId] || state.profiles[state.profileId] || null,
          state.groups,
          state.settings
        );
        state.profiles[state.profileId] = activeProfile;
        state.groups.pinned = activeProfile.pinned;
        state.groups.selected = activeProfile.selected;
        state.settings = activeProfile.settings;
        state.selectedGroup = state.groups.selected;
        resolve();
      }
    );
  });
}

let writeSeq = 0;
let saveQueue = Promise.resolve();
let saveInFlight = false;

// Read back before every write: another tab may have saved a link this tab does not know about.
const MERGE_BEFORE_WRITE_KEYS = [
  STORAGE_KEYS.links,
  STORAGE_KEYS.groups,
  STORAGE_KEYS.profiles,
  STORAGE_KEYS.deletedMap,
  STORAGE_KEYS.deletedGroupsMap,
  STORAGE_KEYS.groupsCreatedMap
];

/** Resolves `{ ok, error, merged }`; serialized so concurrent saves never clobber each other. */
export function saveAppData(state, writerId = '') {
  const activeProfileId = state.profileId || DEFAULT_PROFILE_ID;
  const localProfiles =
    state.profiles && typeof state.profiles === 'object' && !Array.isArray(state.profiles)
      ? state.profiles
      : {};
  const activeProfile = getProfileFromState(state);
  // Captured once: the read and the write must go to the same storage area.
  const storage = globalThis.chrome?.storage?.local;

  const run = () => {
    saveInFlight = true;
    return new Promise((resolve) => {
      if (!storage) {
        resolve({ ok: false, error: 'storage unavailable' });
        return;
      }
      storage.get(MERGE_BEFORE_WRITE_KEYS, (rawStored) => {
        const readError = globalThis.chrome?.runtime?.lastError?.message || '';
        const stored = !readError && rawStored && typeof rawStored === 'object' ? rawStored : {};
        // Merge with the stored value and let tombstone maps have the last word.
        const deletedMap = mergeDeletedMaps(state.deletedMap, stored[STORAGE_KEYS.deletedMap]);
        const deletedGroupsMap = mergeDeletedMaps(
          state.deletedGroupsMap,
          stored[STORAGE_KEYS.deletedGroupsMap]
        );
        const groupsCreatedMap = mergeDeletedMaps(
          state.groupsCreatedMap,
          stored[STORAGE_KEYS.groupsCreatedMap]
        );
        const links = mergeLinkLists(state.links, stored[STORAGE_KEYS.links], deletedMap);
        // Preserve whichever group order has the newer orderUpdatedAt clock.
        const storedGroups = stored[STORAGE_KEYS.groups] || {};
        const localOrderAt = state.groups.orderUpdatedAt || 0;
        const storedOrderAt = storedGroups.orderUpdatedAt || 0;
        const [primaryList, secondaryList] =
          localOrderAt >= storedOrderAt
            ? [state.groups.list || [], storedGroups.list || []]
            : [storedGroups.list || [], state.groups.list || []];
        const groupList = [];
        [...primaryList, ...secondaryList].forEach((name) => {
          if (typeof name !== 'string' || groupList.includes(name)) return;
          if (!isGroupAlive(name, deletedGroupsMap, groupsCreatedMap)) return;
          groupList.push(name);
        });
        const orderUpdatedAt = Math.max(localOrderAt, storedOrderAt);
        const storedProfiles =
          stored[STORAGE_KEYS.profiles] &&
          typeof stored[STORAGE_KEYS.profiles] === 'object' &&
          !Array.isArray(stored[STORAGE_KEYS.profiles])
            ? stored[STORAGE_KEYS.profiles]
            : {};
        const profiles = Object.assign({}, storedProfiles, localProfiles);
        profiles[activeProfileId] = activeProfile;

        storage.set(
          {
            [STORAGE_KEYS.links]: links,
            [STORAGE_KEYS.groups]: {
              list: groupList,
              orderUpdatedAt
            },
            [STORAGE_KEYS.settings]: state.settings,
            [STORAGE_KEYS.profiles]: profiles,
            [STORAGE_KEYS.syncProfile]: activeProfileId,
            [STORAGE_KEYS.deletedMap]: deletedMap,
            [STORAGE_KEYS.deletedGroupsMap]: deletedGroupsMap,
            [STORAGE_KEYS.groupsCreatedMap]: groupsCreatedMap,
            [STORAGE_KEYS.lastWriter]: { id: writerId, seq: (writeSeq += 1) }
          },
          () => {
            const error = globalThis.chrome?.runtime?.lastError?.message || '';
            if (error) {
              resolve({ ok: false, error });
              return;
            }
            state.profiles = profiles;
            state.links = links;
            state.groups = { ...state.groups, list: groupList, orderUpdatedAt };
            state.deletedMap = deletedMap;
            state.deletedGroupsMap = deletedGroupsMap;
            state.groupsCreatedMap = groupsCreatedMap;
            resolve({
              ok: true,
              merged: {
                links,
                groups: { ...state.groups, list: groupList, orderUpdatedAt },
                profiles,
                deletedMap,
                deletedGroupsMap,
                groupsCreatedMap
              }
            });
          }
        );
      });
    });
  };

  const next = saveInFlight ? saveQueue.then(run, run) : run();
  saveQueue = next.then(
    () => {
      saveInFlight = false;
    },
    () => {
      saveInFlight = false;
    }
  );
  return next;
}
