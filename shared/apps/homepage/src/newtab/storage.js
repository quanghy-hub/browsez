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

export const ICON_SIZE_MIN = 32;
export const ICON_SIZE_MAX = 128;
const FUTURE_TS_SLACK_MS = 24 * 60 * 60 * 1000;

function clampFutureTimestamp(ts, now = Date.now()) {
  return Math.min(ts, now + FUTURE_TS_SLACK_MS);
}

export function normalizeSettings(settings) {
  const iconSize = Number(settings?.iconSize);
  return {
    iconSize: Number.isFinite(iconSize)
      ? Math.min(ICON_SIZE_MAX, Math.max(ICON_SIZE_MIN, iconSize))
      : DEFAULT_SETTINGS.iconSize
  };
}

const UNSAFE_MAP_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isUnsafeMapKey(key) {
  return typeof key !== 'string' || !key || UNSAFE_MAP_KEYS.has(key);
}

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
      // Untrusted (stored/cloud) stamps far in the future would win every
      // merge forever; clamp them to a day ahead instead of dropping them.
      out[id] = clampFutureTimestamp(ts, now);
    }
  });
  return out;
}

function stringList(value, { fallback = [], allowed = null } = {}) {
  const raw = Array.isArray(value) ? value : fallback;
  const out = [];
  (Array.isArray(raw) ? raw : []).forEach((item) => {
    if (typeof item !== 'string' || !item || UNSAFE_MAP_KEYS.has(item)) return;
    if (allowed && !allowed.includes(item)) return;
    if (!out.includes(item)) out.push(item);
  });
  return out;
}

/**
 * Fully normalizes a groups value read from storage/another tab: plain
 * object, `list`/`pinned` are deduped string arrays (pinned restricted to
 * the list), `selected` is a string naming a live group when one exists,
 * and `orderUpdatedAt` is a sane clock value.
 */
export function normalizeGroups(value, fallback = DEFAULT_GROUPS) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const fallbackSource =
    fallback && typeof fallback === 'object' && !Array.isArray(fallback) ? fallback : {};
  const base = Object.keys(source).length ? source : fallbackSource;
  const list = stringList(base.list, {
    fallback: Array.isArray(fallbackSource.list) ? fallbackSource.list : DEFAULT_GROUPS.list
  });
  const pinnedSource =
    typeof base.pinned === 'string' ? [base.pinned] : (base.pinned ?? fallbackSource.pinned);
  const pinned = stringList(pinnedSource, { allowed: list.length ? list : [] });
  const selected =
    typeof base.selected === 'string' && list.includes(base.selected)
      ? base.selected
      : list.find((g) => !pinned.includes(g)) || list[0] || '';
  const rawOrder = Number(base.orderUpdatedAt);
  const orderUpdatedAt =
    Number.isFinite(rawOrder) && rawOrder > 0 ? clampFutureTimestamp(rawOrder) : 0;
  return { list, pinned, selected: typeof selected === 'string' ? selected : '', orderUpdatedAt };
}

/** Builds a plain profiles object from untrusted input, skipping unsafe ids. */
export function normalizeProfilesMap(value, fallbackGroups, fallbackSettings) {
  const out = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  Object.entries(value).forEach(([id, profile]) => {
    if (isUnsafeMapKey(id)) return;
    out[id] = normalizeProfile(profile, fallbackGroups, fallbackSettings);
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
  const idless = (Array.isArray(localLinks) ? localLinks : []).filter((link) => link && !link._id);
  const merged = mergeLocalAddsIntoRemote(
    { links: (Array.isArray(otherLinks) ? otherLinks : []).filter(hasId), deletedMap },
    { links: (Array.isArray(localLinks) ? localLinks : []).filter(hasId), deletedMap }
  ).links;
  const links = normalizeLinks(idless.length ? [...merged, ...idless] : merged);
  return links;
}

// Credentialed/whitespace URLs are kept (losslessly apart from embedded
// credentials, which are stripped so they never sync or persist) instead
// of being silently dropped here while another device resurrects them.
// Truly unparseable/non-http(s) URLs return null and are tombstoned by
// callers (see droppedInvalidLinkIds) so the drop propagates consistently.
export function sanitizeHttpUrl(value) {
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

export function droppedInvalidLinkIds(links, at = Date.now()) {
  const out = {};
  if (!Array.isArray(links)) return out;
  links.forEach((link) => {
    if (!link || typeof link !== 'object') return;
    const id = link._id;
    if (typeof id !== 'string' || !id || UNSAFE_MAP_KEYS.has(id)) return;
    if (sanitizeHttpUrl(link.url) === null) out[id] = at;
  });
  return out;
}

export function normalizeLinks(links) {
  if (!Array.isArray(links)) return [];
  return links
    .filter((link) => link && typeof link === 'object' && sanitizeHttpUrl(link.url) !== null)
    .map((link) => {
      const faviconSource = normalizeFaviconSource(link.faviconSource);
      const normalized = {
        ...link,
        url: sanitizeHttpUrl(link.url),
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
  const source = profile && typeof profile === 'object' && !Array.isArray(profile) ? profile : {};
  const groupList = stringList(
    Array.isArray(fallbackGroups?.list) ? fallbackGroups.list : DEFAULT_GROUPS.list,
    { fallback: DEFAULT_GROUPS.list }
  );
  const fallbackPinned = stringList(
    Array.isArray(fallbackGroups?.pinned) ? fallbackGroups.pinned : DEFAULT_GROUPS.pinned,
    { fallback: DEFAULT_GROUPS.pinned, allowed: groupList }
  );
  const pinned = stringList(normalizePinned(source.pinned ?? fallbackPinned), {
    allowed: groupList
  });
  const safePinned = pinned.length ? pinned : fallbackPinned;

  return {
    pinned: safePinned,
    selected: normalizeSelected(source.selected ?? fallbackGroups?.selected, groupList, safePinned),
    settings: normalizeSettings(Object.assign({}, fallbackSettings || {}, source.settings || {}))
  };
}

export function getProfileFromState(state) {
  const groups = state?.groups && typeof state.groups === 'object' ? state.groups : {};
  return normalizeProfile(
    {
      pinned: groups.pinned,
      selected: groups.selected,
      settings: state?.settings
    },
    groups,
    state?.settings
  );
}

// Callback-style chrome.storage with a promise fallback: whichever settles
// first wins, but a callback scheduled by the storage call itself gets its
// macrotask chance first so `lastError` is never raced past.
function callStorageGet(storage, keys, onDone) {
  let settled = false;
  const finish = (result, error) => {
    if (settled) return;
    settled = true;
    onDone(result, error);
  };
  try {
    const maybePromise = storage.get(keys, (result) => {
      const error = globalThis.chrome?.runtime?.lastError?.message || '';
      finish(result && typeof result === 'object' ? result : {}, error);
    });
    if (maybePromise && typeof maybePromise.then === 'function') {
      maybePromise.then(
        (result) =>
          setTimeout(() => finish(result && typeof result === 'object' ? result : {}, ''), 0),
        (err) =>
          setTimeout(() => finish({}, err?.message || String(err || 'storage read failed')), 0)
      );
    }
  } catch (err) {
    finish({}, err?.message || String(err || 'storage read failed'));
  }
}

function callStorageSet(storage, value, onDone) {
  let settled = false;
  const finish = (error) => {
    if (settled) return;
    settled = true;
    onDone(error);
  };
  try {
    const maybePromise = storage.set(value, () => {
      finish(globalThis.chrome?.runtime?.lastError?.message || '');
    });
    if (maybePromise && typeof maybePromise.then === 'function') {
      maybePromise.then(
        () => setTimeout(() => finish(''), 0),
        (err) => setTimeout(() => finish(err?.message || String(err || 'storage write failed')), 0)
      );
    }
  } catch (err) {
    finish(err?.message || String(err || 'storage write failed'));
  }
}

const LOAD_KEYS = [
  STORAGE_KEYS.links,
  STORAGE_KEYS.groups,
  STORAGE_KEYS.settings,
  STORAGE_KEYS.profiles,
  STORAGE_KEYS.syncProfile,
  STORAGE_KEYS.deletedMap,
  STORAGE_KEYS.deletedGroupsMap,
  STORAGE_KEYS.groupsCreatedMap
];

export function loadAppData(state) {
  const target = state && typeof state === 'object' ? state : {};
  return new Promise((resolve) => {
    const applyReadFailure = (error) => {
      // Distinguish a failed read from a fresh install: flag it (saves check
      // this and stay read-only) and keep any in-memory state the caller had
      // instead of silently substituting the starter data.
      target.storageReadFailed = true;
      target.storageError = error || 'storage read failed';
      target.links = Array.isArray(target.links)
        ? normalizeLinks(target.links)
        : normalizeLinks(deepClone(DEFAULT_LINKS));
      target.groups =
        target.groups && typeof target.groups === 'object'
          ? normalizeGroups(target.groups, DEFAULT_GROUPS)
          : deepClone(DEFAULT_GROUPS);
      target.settings = normalizeSettings(target.settings);
      if (
        !target.profiles ||
        typeof target.profiles !== 'object' ||
        Array.isArray(target.profiles)
      ) {
        target.profiles = deepClone(DEFAULT_PROFILES);
      }
      if (isUnsafeMapKey(target.profileId)) target.profileId = DEFAULT_PROFILE_ID;
      target.deletedMap = normalizeDeletedMap(target.deletedMap);
      target.deletedGroupsMap = normalizeDeletedMap(target.deletedGroupsMap);
      target.groupsCreatedMap = normalizeDeletedMap(target.groupsCreatedMap);
      target.selectedGroup =
        typeof target.selectedGroup === 'string' &&
        target.groups.list.includes(target.selectedGroup)
          ? target.selectedGroup
          : target.groups.selected || '';
      resolve();
    };
    const storage = globalThis.chrome?.storage?.local;
    if (!storage || typeof storage.get !== 'function') {
      applyReadFailure('storage unavailable');
      return;
    }
    callStorageGet(storage, LOAD_KEYS, (rawResult, error) => {
      if (error) {
        applyReadFailure(error);
        return;
      }
      const result = rawResult && typeof rawResult === 'object' ? rawResult : {};
      target.storageReadFailed = false;
      target.storageError = '';
      const storedProfileId = result[STORAGE_KEYS.syncProfile];
      target.profileId = !isUnsafeMapKey(storedProfileId) ? storedProfileId : DEFAULT_PROFILE_ID;
      target.deletedMap = normalizeDeletedMap(result[STORAGE_KEYS.deletedMap]);
      target.deletedGroupsMap = normalizeDeletedMap(result[STORAGE_KEYS.deletedGroupsMap]);
      // Same TTL as tombstones: a creation stamp only matters while a tombstone
      // for that name exists, and both expire together.
      target.groupsCreatedMap = normalizeDeletedMap(result[STORAGE_KEYS.groupsCreatedMap]);

      // Starter links only on a fresh install: a user who deleted every link keeps an empty page.
      const storedLinks = result[STORAGE_KEYS.links];
      const hasSavedData =
        Array.isArray(storedLinks) && (storedLinks.length > 0 || !!result[STORAGE_KEYS.groups]);
      if (hasSavedData) {
        // Record tombstones for stored links dropped as unusable so the
        // next save propagates the drop instead of resurrecting them.
        Object.assign(target.deletedMap, droppedInvalidLinkIds(storedLinks));
        target.links = normalizeLinks(storedLinks);
        target.groups = normalizeGroups(result[STORAGE_KEYS.groups], DEFAULT_GROUPS);
      } else {
        target.links = normalizeLinks(deepClone(DEFAULT_LINKS));
        target.groups = deepClone(DEFAULT_GROUPS);
      }

      target.settings = normalizeSettings(result[STORAGE_KEYS.settings]);
      const savedProfiles = normalizeProfilesMap(
        result[STORAGE_KEYS.profiles],
        target.groups,
        target.settings
      );
      const defaultProfiles = normalizeProfilesMap(
        deepClone(DEFAULT_PROFILES),
        target.groups,
        target.settings
      );
      target.profiles = { ...defaultProfiles, ...savedProfiles };

      const activeProfile = normalizeProfile(
        savedProfiles[target.profileId] || target.profiles[target.profileId] || null,
        target.groups,
        target.settings
      );
      target.profiles[target.profileId] = activeProfile;
      target.groups.pinned = activeProfile.pinned;
      target.groups.selected = activeProfile.selected;
      target.settings = activeProfile.settings;
      target.selectedGroup = target.groups.selected;
      resolve();
    });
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
  if (!state || typeof state !== 'object') state = {};
  const activeProfileId = !isUnsafeMapKey(state.profileId) ? state.profileId : DEFAULT_PROFILE_ID;
  const localProfiles =
    state.profiles && typeof state.profiles === 'object' && !Array.isArray(state.profiles)
      ? state.profiles
      : {};
  const localGroups =
    state.groups && typeof state.groups === 'object' && !Array.isArray(state.groups)
      ? state.groups
      : {};
  // Captured once: the read and the write must go to the same storage area.
  const storage = globalThis.chrome?.storage?.local;

  const run = () => {
    saveInFlight = true;
    return new Promise((resolve) => {
      if (state.storageReadFailed) {
        // The initial read failed: in-memory state may be starter/placeholder
        // data, so writing would clobber the real stored data. Stay read-only.
        resolve({ ok: false, error: state.storageError || 'storage read failed' });
        return;
      }
      if (!storage || typeof storage.get !== 'function' || typeof storage.set !== 'function') {
        resolve({ ok: false, error: 'storage unavailable' });
        return;
      }
      callStorageGet(storage, MERGE_BEFORE_WRITE_KEYS, (rawStored, readError) => {
        if (readError) {
          // Never treat a failed merge-read as empty storage and clobber it.
          resolve({ ok: false, error: readError });
          return;
        }
        const stored = rawStored && typeof rawStored === 'object' ? rawStored : {};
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
        // Links dropped for unusable URLs get tombstones persisted with this
        // write, so the drop propagates instead of resurrecting elsewhere.
        Object.assign(
          deletedMap,
          droppedInvalidLinkIds(state.links),
          droppedInvalidLinkIds(stored[STORAGE_KEYS.links])
        );
        const links = mergeLinkLists(state.links, stored[STORAGE_KEYS.links], deletedMap);
        // Preserve whichever group order has the newer orderUpdatedAt clock.
        const storedGroups = normalizeGroups(stored[STORAGE_KEYS.groups], localGroups);
        const localOrderAt = Number(localGroups.orderUpdatedAt) || 0;
        const storedOrderAt = Number.isFinite(Number(storedGroups.orderUpdatedAt))
          ? storedGroups.orderUpdatedAt
          : 0;
        const [primaryList, secondaryList] =
          localOrderAt > storedOrderAt
            ? [localGroups.list || [], storedGroups.list]
            : [storedGroups.list, localGroups.list || []];
        const groupList = [];
        [...primaryList, ...secondaryList].forEach((name) => {
          if (typeof name !== 'string' || !name || UNSAFE_MAP_KEYS.has(name)) return;
          if (groupList.includes(name)) return;
          if (!isGroupAlive(name, deletedGroupsMap, groupsCreatedMap)) return;
          groupList.push(name);
        });
        const orderUpdatedAt = Math.max(localOrderAt, storedOrderAt);
        const mergedGroups = { ...localGroups, list: groupList, orderUpdatedAt };
        // Re-normalize the active profile against the pruned list: an orphan
        // selectedGroup would otherwise make the add-link modal pick list[0].
        const activeProfile = normalizeProfile(
          {
            pinned: mergedGroups.pinned,
            selected: state.selectedGroup ?? mergedGroups.selected,
            settings: state.settings
          },
          mergedGroups,
          state.settings
        );
        // Per-profile merge: the just-read stored profile (possibly another
        // tab's newer edit) wins scalar fields (`selected`, settings) for
        // non-active profiles, pinned lists are unioned, and local-only
        // profiles/fields are kept. Blindly assigning local over stored
        // would clobber the other tab's inactive-profile edits.
        const storedProfiles = normalizeProfilesMap(
          stored[STORAGE_KEYS.profiles],
          mergedGroups,
          state.settings
        );
        const normalizedLocalProfiles = normalizeProfilesMap(
          localProfiles,
          mergedGroups,
          state.settings
        );
        const profiles = { ...storedProfiles };
        Object.entries(normalizedLocalProfiles).forEach(([id, localProfile]) => {
          if (id === activeProfileId) return;
          const storedProfile = profiles[id];
          if (!storedProfile) {
            profiles[id] = localProfile;
            return;
          }
          const pinned = stringList([...localProfile.pinned, ...storedProfile.pinned], {
            allowed: groupList
          });
          profiles[id] = {
            pinned,
            selected: groupList.includes(storedProfile.selected)
              ? storedProfile.selected
              : groupList.includes(localProfile.selected)
                ? localProfile.selected
                : normalizeSelected(undefined, groupList, pinned),
            settings: normalizeSettings({ ...localProfile.settings, ...storedProfile.settings })
          };
        });
        profiles[activeProfileId] = activeProfile;

        callStorageSet(
          storage,
          {
            [STORAGE_KEYS.links]: links,
            [STORAGE_KEYS.groups]: {
              list: groupList,
              orderUpdatedAt,
              // Persist selection/pinned explicitly (not only via profiles)
              // so a pruned selectedGroup is never left stale in groups.
              pinned: [...activeProfile.pinned],
              selected: activeProfile.selected
            },
            [STORAGE_KEYS.settings]: activeProfile.settings,
            [STORAGE_KEYS.profiles]: profiles,
            [STORAGE_KEYS.syncProfile]: activeProfileId,
            [STORAGE_KEYS.deletedMap]: deletedMap,
            [STORAGE_KEYS.deletedGroupsMap]: deletedGroupsMap,
            [STORAGE_KEYS.groupsCreatedMap]: groupsCreatedMap,
            [STORAGE_KEYS.lastWriter]: { id: writerId, seq: (writeSeq += 1) }
          },
          (error) => {
            if (error) {
              resolve({ ok: false, error });
              return;
            }
            state.profiles = profiles;
            state.links = links;
            state.groups = {
              ...mergedGroups,
              pinned: [...activeProfile.pinned],
              selected: activeProfile.selected
            };
            state.selectedGroup = activeProfile.selected;
            state.settings = activeProfile.settings;
            state.deletedMap = deletedMap;
            state.deletedGroupsMap = deletedGroupsMap;
            state.groupsCreatedMap = groupsCreatedMap;
            resolve({
              ok: true,
              merged: {
                links,
                groups: state.groups,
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
