import {
  asArray,
  asObject,
  encodeText,
  APP_ID_PATTERN,
  MAX_ENCRYPTED_PROFILE_BYTES,
  MAX_GROUP_NAME_CHARS,
  MAX_STATE_GROUPS,
  MAX_STATE_LINKS,
  MAX_STATE_PROFILES,
  MAX_TOMBSTONE_ENTRIES,
  STATE_VERSION,
} from './utils.js';
import { DELETED_MAP_TTL_MS, MAX_CLOCK_SKEW_MS } from '../../sync-core/tombstone.js';

export { DELETED_MAP_TTL_MS, MAX_CLOCK_SKEW_MS };

const UNSAFE_MAP_KEYS = new Set(['__proto__', 'constructor', 'prototype', 'hasOwnProperty', 'toString', 'valueOf']);

// Backup b is the state as it was before a write, refreshed at most this often, so it never holds the
// latest (possibly accidental) change.
export const BACKUP_B_MIN_AGE_MS = 1000 * 60 * 60;
export const DEFAULT_BACKUP_A_HOUR = 1;
export const DEFAULT_BACKUP_A_TIME_ZONE = 'Asia/Ho_Chi_Minh';

// Rejects an oversized state push before anything is written, so no object in
// R2 can carry a huge field back to every device. Returns "" when it fits.
export function stateWriteRejection(payload) {
  const body = asObject(payload);

  const linkCount = asArray(body.links).length;
  if (linkCount > MAX_STATE_LINKS) {
    return `Too many links (max ${MAX_STATE_LINKS})`;
  }

  const profileKeys = Object.keys(asObject(body.profiles));
  if (profileKeys.length > MAX_STATE_PROFILES) {
    return `Too many profiles (max ${MAX_STATE_PROFILES})`;
  }

  const groups = asObject(body.groups);
  if (asArray(groups.list).length > MAX_STATE_GROUPS || asArray(groups.pinned).length > MAX_STATE_GROUPS) {
    return `Too many groups (max ${MAX_STATE_GROUPS})`;
  }

  for (const map of [body.deletedMap, body.deletedGroupsMap, body.groupsCreatedMap]) {
    if (Object.keys(asObject(map)).length > MAX_TOMBSTONE_ENTRIES) {
      return `Too many tombstone entries (max ${MAX_TOMBSTONE_ENTRIES})`;
    }
  }

  const encrypted = [];
  const single = asObject(body.profile).encrypted;
  if (typeof single === 'string' && single) encrypted.push(single);
  Object.values(asObject(body.profiles)).forEach((profile) => {
    const value = asObject(profile).encrypted;
    if (typeof value === 'string' && value) encrypted.push(value);
  });
  if (encrypted.some((value) => encodeText(value).length > MAX_ENCRYPTED_PROFILE_BYTES)) {
    return `Encrypted profile too large (max ${MAX_ENCRYPTED_PROFILE_BYTES} bytes)`;
  }

  return '';
}

export function normalizeBackupAHour(_value) {
  return DEFAULT_BACKUP_A_HOUR;
}

export function normalizeTimeZone(value) {
  if (typeof value !== 'string') return DEFAULT_BACKUP_A_TIME_ZONE;
  const trimmed = value.trim();
  if (!trimmed) return DEFAULT_BACKUP_A_TIME_ZONE;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return trimmed;
  } catch {
    return DEFAULT_BACKUP_A_TIME_ZONE;
  }
}

export function normalizeDeletedMap(value, now = Date.now()) {
  const out = {};
  const cap = now + MAX_CLOCK_SKEW_MS;
  Object.entries(asObject(value)).forEach(([id, ts]) => {
    if (
      !UNSAFE_MAP_KEYS.has(id) &&
      APP_ID_PATTERN.test(id) &&
      Number.isSafeInteger(ts) &&
      ts > now - DELETED_MAP_TTL_MS
    ) {
      out[id] = Math.min(ts, cap);
    }
  });
  return out;
}

export function normalizeDeletedNamesMap(value, now = Date.now()) {
  const out = {};
  const cap = now + MAX_CLOCK_SKEW_MS;
  Object.entries(asObject(value)).forEach(([name, ts]) => {
    if (
      typeof name === 'string' &&
      name.length > 0 &&
      name.length <= MAX_GROUP_NAME_CHARS &&
      !UNSAFE_MAP_KEYS.has(name) &&
      Number.isSafeInteger(ts) &&
      ts > now - DELETED_MAP_TTL_MS
    ) {
      out[name] = Math.min(ts, cap);
    }
  });
  return out;
}

export function normalizeSession(session, index) {
  const s = asObject(session);
  return {
    name: typeof s.name === 'string' ? s.name : `Session ${index + 1}`,
    updatedAt: Number.isSafeInteger(s.updatedAt) ? s.updatedAt : null,
    cookies: asArray(s.cookies),
    localStorage: asObject(s.localStorage),
    sessionStorage: asObject(s.sessionStorage),
  };
}

export function normalizeSite(site) {
  const s = asObject(site);
  const sessions = asArray(s.sessions).map((session, index) =>
    normalizeSession(session, index)
  );
  return {
    id: typeof s.id === 'string' ? s.id : '',
    origin: typeof s.origin === 'string' ? s.origin : '',
    host: typeof s.host === 'string' ? s.host : '',
    activeSlot: Number.isInteger(s.activeSlot) ? s.activeSlot : null,
    sessions,
  };
}

export function normalizeProfile(value, fallbackGroups = {}) {
  const profile = asObject(value);

  // Clients may push end-to-end encrypted payloads (opaque string).
  if (typeof profile.encrypted === 'string' && profile.encrypted) {
    return { encrypted: profile.encrypted };
  }

  const normalized = {};
  const groupList = asArray(fallbackGroups.list);

  if (Object.prototype.hasOwnProperty.call(profile, 'sites')) {
    normalized.sites = asArray(profile.sites).map(normalizeSite);
  }
  if (Object.prototype.hasOwnProperty.call(profile, 'settings')) {
    normalized.settings = asObject(profile.settings);
  }
  // Distinguish 'pinned absent' (fall back) from 'pinned: []' (explicitly
  // cleared): an empty array must not resurrect fallbackGroups.pinned.
  const hasPinned = Object.prototype.hasOwnProperty.call(profile, 'pinned');
  if (hasPinned || asArray(fallbackGroups.pinned).length) {
    const rawPinned = hasPinned ? asArray(profile.pinned) : asArray(fallbackGroups.pinned);
    const groupSet = new Set(groupList);
    normalized.pinned = groupList.length
      ? rawPinned.filter((name) => groupSet.has(name))
      : rawPinned;
  }
  if (typeof profile.selected === 'string' || typeof fallbackGroups.selected === 'string') {
    const selected =
      typeof profile.selected === 'string' ? profile.selected : fallbackGroups.selected;
    normalized.selected = groupList.length && !groupList.includes(selected) ? '' : selected;
  }
  if (Object.prototype.hasOwnProperty.call(profile, 'siteVolumes')) {
    normalized.siteVolumes = asObject(profile.siteVolumes);
  }

  return normalized;
}

export function normalizeStoredState(value, appId) {
  const state = asObject(value);
  const groups = asObject(state.groups);
  const rawProfiles = asObject(state.profiles);
  const profiles = {};

  Object.entries(rawProfiles).forEach(([profileId, profile]) => {
    if (APP_ID_PATTERN.test(profileId)) {
      profiles[profileId] = normalizeProfile(profile, groups);
    }
  });

  const legacyProfileId = String(state.profileId || '').toLowerCase();
  if (!Object.keys(profiles).length && APP_ID_PATTERN.test(legacyProfileId)) {
    profiles[legacyProfileId] = normalizeProfile(null, groups);
  }

  const groupList = asArray(groups.list).filter(
    (name) => typeof name === 'string' && name.length > 0 && name.length <= MAX_GROUP_NAME_CHARS
  );
  const groupPinned = asArray(groups.pinned).filter(
    (name) => typeof name === 'string' && name.length > 0 && name.length <= MAX_GROUP_NAME_CHARS
  );

  return {
    version: STATE_VERSION,
    appId,
    links: asArray(state.links),
    groups: {
      list: groupList,
      pinned: groupPinned,
      selected: typeof groups.selected === 'string' ? groups.selected.slice(0, MAX_GROUP_NAME_CHARS) : '',
      orderUpdatedAt: Number.isSafeInteger(groups.orderUpdatedAt) && groups.orderUpdatedAt >= 0 ? groups.orderUpdatedAt : 0,
    },
    profiles,
    deletedMap: normalizeDeletedMap(state.deletedMap),
    deletedGroupsMap: normalizeDeletedNamesMap(state.deletedGroupsMap),
    groupsCreatedMap: normalizeDeletedNamesMap(state.groupsCreatedMap),
    revision: Number.isSafeInteger(state.revision) && state.revision >= 0 ? state.revision : 0,
    updatedAt: typeof state.updatedAt === 'string' ? state.updatedAt : null,
    backupAHour: normalizeBackupAHour(state.backupAHour),
    backupATimeZone: normalizeTimeZone(state.backupATimeZone),
    backupSlot: typeof state.backupSlot === 'string' ? state.backupSlot : null,
    backupUpdatedAt: typeof state.backupUpdatedAt === 'string' ? state.backupUpdatedAt : null,
    backupADateKey: typeof state.backupADateKey === 'string' ? state.backupADateKey : null,
  };
}
