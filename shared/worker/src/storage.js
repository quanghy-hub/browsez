import { asArray, asObject, getLocalDateParts, APP_ID_PATTERN, STATE_VERSION } from './utils.js';
import {
  DELETED_MAP_TTL_MS,
  DEFAULT_BACKUP_A_HOUR,
  normalizeDeletedMap,
  normalizeDeletedNamesMap,
  normalizeProfile,
  normalizeStoredState,
  normalizeTimeZone,
} from './models.js';

export function getStateKey(appId) {
  return `apps/${appId}/state.v1.json`;
}

export function getBackupKey(appId, slot) {
  return `apps/${appId}/backup-${slot}.v1.json`;
}

function mergeDeletedMap(existing, incoming) {
  const out = normalizeDeletedMap(existing);
  Object.entries(incoming).forEach(([id, ts]) => {
    if (APP_ID_PATTERN.test(id) && Number.isSafeInteger(ts)) {
      out[id] = Math.max(out[id] || 0, ts);
    }
  });
  const pruneBefore = Date.now() - DELETED_MAP_TTL_MS;
  Object.keys(out).forEach((id) => {
    if (out[id] < pruneBefore) delete out[id];
  });
  return out;
}

function mergeDeletedNamesMap(existing, incoming) {
  const out = normalizeDeletedNamesMap(existing);
  Object.entries(asObject(incoming)).forEach(([name, ts]) => {
    if (typeof name === 'string' && name && Number.isSafeInteger(ts)) {
      out[name] = Math.max(out[name] || 0, ts);
    }
  });
  const pruneBefore = Date.now() - DELETED_MAP_TTL_MS;
  Object.keys(out).forEach((name) => {
    if (out[name] < pruneBefore) delete out[name];
  });
  return out;
}

export async function readState(bucket, appId) {
  const object = await bucket.get(getStateKey(appId));
  if (!object) return normalizeStoredState(null, appId);

  try {
    const state = normalizeStoredState(await object.json(), appId);
    state._etag = object.etag;
    return state;
  } catch {
    return normalizeStoredState(null, appId);
  }
}

export async function readBackup(bucket, appId, slot) {
  const object = await bucket.get(getBackupKey(appId, slot));
  if (!object) return null;

  try {
    return normalizeStoredState(await object.json(), appId);
  } catch {
    return null;
  }
}

export async function writeObject(bucket, key, state, options = {}) {
  await bucket.put(key, JSON.stringify(state, null, 2), {
    httpMetadata: {
      contentType: 'application/json; charset=utf-8',
    },
    ...options,
  });
}

export async function writeBackup(bucket, appId, slot, sourceState = null, now = new Date()) {
  const current = sourceState || (await readState(bucket, appId));
  if (!current || current.revision <= 0) {
    const err = new Error('State not found');
    err.status = 404;
    throw err;
  }
  const timeZone = normalizeTimeZone(current.backupATimeZone);
  const { dateKey } = getLocalDateParts(now, timeZone);

  const backup = {
    ...current,
    backupSlot: slot,
    backupUpdatedAt: now.toISOString(),
    backupADateKey: slot === 'a' ? dateKey : current.backupADateKey,
  };
  await writeObject(bucket, getBackupKey(appId, slot), backup);
  return backup;
}

export async function maybeRunScheduledBackupA(bucket, appId, snapshot, now = new Date()) {
  const existingBackup = await readBackup(bucket, appId, 'a');
  const timeZone = normalizeTimeZone(snapshot.backupATimeZone);
  const { dateKey, hour } = getLocalDateParts(now, timeZone);
  if (hour !== DEFAULT_BACKUP_A_HOUR) {
    return;
  }
  if (existingBackup?.backupADateKey === dateKey) return;

  await writeBackup(bucket, appId, 'a', snapshot, now);
}

export async function runScheduledBackups(bucket, now = new Date()) {
  const listed = await bucket.list({ prefix: 'apps/' });
  for (const obj of listed.objects || []) {
    const match = obj.key.match(/^apps\/([^/]+)\/state\.v1\.json$/);
    if (!match) continue;
    const appId = match[1];
    const snapshot = await readState(bucket, appId);
    if (snapshot?.revision > 0) {
      await maybeRunScheduledBackupA(bucket, appId, snapshot, now);
    }
  }
}

export async function writeState(bucket, appId, incoming) {
  const existing = await readState(bucket, appId);
  const payload = asObject(incoming);
  const groups = asObject(payload.groups);
  const profileId = String(payload.profileId || '').toLowerCase();

  if (profileId && !APP_ID_PATTERN.test(profileId)) {
    throw new Error('Invalid profileId');
  }

  if (Number.isSafeInteger(payload.baseRevision) && payload.baseRevision !== existing.revision) {
    const err = new Error('Revision conflict');
    err.status = 409;
    throw err;
  }

  const nextDeletedMap = mergeDeletedMap(existing.deletedMap, asObject(payload.deletedMap));
  const nextDeletedGroupsMap = mergeDeletedNamesMap(
    existing.deletedGroupsMap,
    asObject(payload.deletedGroupsMap)
  );

  let nextGroups;
  if (Object.prototype.hasOwnProperty.call(payload, 'groups')) {
    const incomingList = asArray(groups.list);
    const existingList = asArray(existing.groups?.list);
    const mergedSet = new Set(existingList.filter((name) => !nextDeletedGroupsMap[name]));
    incomingList.forEach((name) => {
      if (typeof name === 'string' && name && !nextDeletedGroupsMap[name] && !mergedSet.has(name)) {
        mergedSet.add(name);
      }
    });
    nextGroups = {
      list: [...mergedSet],
      pinned: asArray(groups.pinned),
      selected: typeof groups.selected === 'string' ? groups.selected : '',
    };
  } else {
    nextGroups = existing.groups;
  }

  const next = {
    version: STATE_VERSION,
    appId,
    links: Object.prototype.hasOwnProperty.call(payload, 'links')
      ? asArray(payload.links)
      : existing.links,
    groups: nextGroups,
    profiles: { ...existing.profiles },
    deletedMap: nextDeletedMap,
    deletedGroupsMap: nextDeletedGroupsMap,
    revision: existing.revision + 1,
    updatedAt: new Date().toISOString(),
    backupAHour: DEFAULT_BACKUP_A_HOUR,
    backupATimeZone: normalizeTimeZone(existing.backupATimeZone),
  };

  if (profileId) {
    next.profiles[profileId] = normalizeProfile(payload.profile, groups);
  } else {
    Object.entries(asObject(payload.profiles)).forEach(([id, profile]) => {
      if (APP_ID_PATTERN.test(id)) {
        next.profiles[id] = normalizeProfile(profile, groups);
      }
    });
  }

  const options = existing._etag ? { onlyIf: { etagMatches: existing._etag } } : {};
  delete next._etag;

  try {
    await writeObject(bucket, getStateKey(appId), next, options);
  } catch (err) {
    if (err.message && err.message.includes('Precondition Failed')) {
      const conflict = new Error('Revision conflict (ETag mismatch)');
      conflict.status = 409;
      throw conflict;
    }
    throw err;
  }

  await writeBackup(bucket, appId, 'b', next);
  await maybeRunScheduledBackupA(bucket, appId, next);

  return next;
}
