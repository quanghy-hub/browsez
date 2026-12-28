import {
  asArray,
  asObject,
  encodeText,
  getLocalDateParts,
  httpError,
  APP_ID_PATTERN,
  MAX_GROUP_NAME_CHARS,
  MAX_STATE_BYTES,
  MAX_STATE_GROUPS,
  MAX_STATE_PROFILES,
  STATE_VERSION,
} from './utils.js';
import {
  BACKUP_B_MIN_AGE_MS,
  DEFAULT_BACKUP_A_HOUR,
  DEFAULT_BACKUP_A_TIME_ZONE,
  MAX_CLOCK_SKEW_MS,
  normalizeDeletedMap,
  normalizeDeletedNamesMap,
  normalizeProfile,
  normalizeStoredState,
  normalizeTimeZone,
} from './models.js';
import { isGroupAlive, mergeDeletedMaps } from '../../sync-core/tombstone.js';

export { isGroupAlive } from '../../sync-core/tombstone.js';

export function getStateKey(appId) {
  return `apps/${appId}/state.v1.json`;
}

export function getBackupKey(appId, slot) {
  return `apps/${appId}/backup-${slot}.v1.json`;
}

export async function readState(bucket, appId) {
  const object = await bucket.get(getStateKey(appId));
  if (!object) return normalizeStoredState(null, appId);

  let state;
  try {
    state = normalizeStoredState(await object.json(), appId);
  } catch (err) {
    // Log corruption while preserving the etag so a subsequent write can replace it.
    console.error(`Corrupt state JSON for app ${appId}`, err);
    state = normalizeStoredState(null, appId);
  }
  state._etag = object.etag;
  return state;
}

export async function readBackup(bucket, appId, slot) {
  const object = await bucket.get(getBackupKey(appId, slot));
  if (!object) return null;

  try {
    return normalizeStoredState(await object.json(), appId);
  } catch (err) {
    console.error(`Corrupt backup ${slot} JSON for app ${appId}`, err);
    return null;
  }
}

// Returns the R2 put() result: null when an `onlyIf` precondition failed and
// nothing was stored.
export async function writeObject(bucket, key, state, options = {}) {
  return bucket.put(key, JSON.stringify(state), {
    httpMetadata: {
      contentType: 'application/json; charset=utf-8',
    },
    ...options,
  });
}

export async function writeBackup(bucket, appId, slot, sourceState = null, now = new Date()) {
  // Drop the internal etag so it never ends up in a stored backup.
  const { _etag, ...current } = sourceState || (await readState(bucket, appId));
  if (!current || current.revision <= 0) {
    throw httpError(404, 'State not found');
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
  const timeZone = normalizeTimeZone(snapshot.backupATimeZone);
  const { dateKey, hour } = getLocalDateParts(now, timeZone);
  if (hour !== DEFAULT_BACKUP_A_HOUR) {
    return;
  }
  const existingBackup = await readBackup(bucket, appId, 'a');
  if (existingBackup?.backupADateKey === dateKey) return;

  await writeBackup(bucket, appId, 'a', snapshot, now);
}

// Backup b holds the state from before a write and is refreshed at most once per BACKUP_B_MIN_AGE_MS,
// so an accidental change (a deleted group) that was just pushed can still be undone from it.
async function maybeRotateBackupB(bucket, appId, previous, now = new Date()) {
  if (!previous || !(previous.revision > 0)) return;
  const current = await readBackup(bucket, appId, 'b');
  const updatedAt = Date.parse(current?.backupUpdatedAt || '');
  if (Number.isFinite(updatedAt) && now.getTime() - updatedAt < BACKUP_B_MIN_AGE_MS) return;
  await writeBackup(bucket, appId, 'b', previous, now);
}

export async function runScheduledBackups(bucket, now = new Date()) {
  // R2 returns at most one page of keys per call; without following the
  // cursor every app past the first page would silently never be backed up.
  let cursor;
  do {
    const listed = await bucket.list(cursor ? { prefix: 'apps/', cursor } : { prefix: 'apps/' });
    for (const obj of listed.objects || []) {
      const match = obj.key.match(/^apps\/([^/]+)\/state\.v1\.json$/);
      if (!match || !APP_ID_PATTERN.test(match[1])) continue;
      const appId = match[1];
      try {
        const snapshot = await readState(bucket, appId);
        if (snapshot?.revision > 0) {
          await maybeRunScheduledBackupA(bucket, appId, snapshot, now);
        }
      } catch (err) {
        console.error(`Scheduled backup failed for app ${appId}`, err);
      }
    }
    const next = listed.truncated ? listed.cursor : undefined;
    cursor = next && next !== cursor ? next : undefined;
  } while (cursor);
}

// Session profiles carry cookies and web storage; only encrypted envelopes
// are accepted so nobody holding the API code can inject plaintext sessions.
function isPlaintextSessionProfile(profile) {
  const value = asObject(profile);
  if (typeof value.encrypted === 'string' && value.encrypted) return false;
  return Object.prototype.hasOwnProperty.call(value, 'sites');
}

// R2 reports a failed onlyIf precondition by resolving to null. A thrown
// precondition error means the same thing, so both are conflicts.
function isPreconditionFailure(err) {
  return err?.status === 412 || /precondition/i.test(String(err?.message || ''));
}

export async function writeState(bucket, appId, incoming) {
  const existing = await readState(bucket, appId);
  const payload = asObject(incoming);
  if (payload.profileId !== undefined && typeof payload.profileId !== 'string') {
    throw httpError(400, 'Invalid profileId');
  }
  const profileId = (payload.profileId || '').toLowerCase();

  if (profileId && !APP_ID_PATTERN.test(profileId)) {
    throw httpError(400, 'Invalid profileId');
  }

  const incomingProfiles = profileId ? [payload.profile] : Object.values(asObject(payload.profiles));
  if (incomingProfiles.some(isPlaintextSessionProfile)) {
    throw httpError(400, 'Session profiles must be end-to-end encrypted');
  }

  if (
    payload.baseRevision !== undefined &&
    payload.baseRevision !== null &&
    (!Number.isSafeInteger(payload.baseRevision) || payload.baseRevision < 0)
  ) {
    throw httpError(400, 'Invalid baseRevision');
  }
  if (Number.isSafeInteger(payload.baseRevision) && payload.baseRevision !== existing.revision) {
    throw httpError(409, 'Revision conflict');
  }

  const nowMs = Date.now();
  const nextDeletedMap = mergeDeletedMaps(existing.deletedMap, normalizeDeletedMap(payload.deletedMap, nowMs));
  const nextDeletedGroupsMap = mergeDeletedMaps(
    existing.deletedGroupsMap,
    normalizeDeletedNamesMap(payload.deletedGroupsMap, nowMs)
  );
  // Clients that predate groupsCreatedMap simply do not send it.
  const nextGroupsCreatedMap = mergeDeletedMaps(
    existing.groupsCreatedMap,
    normalizeDeletedNamesMap(payload.groupsCreatedMap, nowMs)
  );
  const groupAlive = (name) => isGroupAlive(name, nextDeletedGroupsMap, nextGroupsCreatedMap);

  let nextGroups;
  if (Object.prototype.hasOwnProperty.call(payload, 'groups')) {
    if (!payload.groups || typeof payload.groups !== 'object' || Array.isArray(payload.groups)) {
      throw httpError(400, 'Invalid groups payload');
    }
    const groups = payload.groups;
    const incomingList = asArray(groups.list).filter(
      (name) => typeof name === 'string' && name.length > 0 && name.length <= MAX_GROUP_NAME_CHARS && groupAlive(name)
    );
    const existingList = asArray(existing.groups?.list).filter(groupAlive);
    const rawOrderAt = Number.isSafeInteger(groups.orderUpdatedAt) && groups.orderUpdatedAt >= 0
      ? Math.min(groups.orderUpdatedAt, nowMs + MAX_CLOCK_SKEW_MS)
      : 0;
    const existingOrderAt = Math.min(existing.groups?.orderUpdatedAt || 0, nowMs + MAX_CLOCK_SKEW_MS);
    // The client's order wins when it was built on the current revision (a stale base is a 409 above)
    // or when it is newer; groups only the other side has are appended, so none is ever dropped.
    const clientOrderWins = Number.isSafeInteger(payload.baseRevision) || rawOrderAt > existingOrderAt;
    const [primary, secondary] = clientOrderWins ? [incomingList, existingList] : [existingList, incomingList];
    const mergedList = [...new Set([...primary, ...secondary])];
    if (mergedList.length > MAX_STATE_GROUPS) {
      throw httpError(413, `Too many groups (max ${MAX_STATE_GROUPS})`);
    }
    const mergedPinned = asArray(groups.pinned).filter(
      (name) => typeof name === 'string' && name.length > 0 && name.length <= MAX_GROUP_NAME_CHARS && groupAlive(name)
    );
    nextGroups = {
      list: mergedList,
      pinned: mergedPinned.slice(0, MAX_STATE_GROUPS),
      selected: typeof groups.selected === 'string' && groupAlive(groups.selected)
        ? groups.selected.slice(0, MAX_GROUP_NAME_CHARS)
        : '',
      orderUpdatedAt: Math.max(rawOrderAt, existingOrderAt),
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
    groupsCreatedMap: nextGroupsCreatedMap,
    revision: existing.revision + 1,
    updatedAt: new Date().toISOString(),
    backupAHour: DEFAULT_BACKUP_A_HOUR,
    backupATimeZone: normalizeTimeZone(existing.backupATimeZone),
  };

  if (profileId) {
    next.profiles[profileId] = normalizeProfile(payload.profile, nextGroups);
  } else {
    Object.entries(asObject(payload.profiles)).forEach(([id, profile]) => {
      if (APP_ID_PATTERN.test(id)) {
        next.profiles[id] = normalizeProfile(profile, nextGroups);
      }
    });
  }
  if (Object.keys(next.profiles).length > MAX_STATE_PROFILES) {
    throw httpError(413, `Too many profiles (max ${MAX_STATE_PROFILES})`);
  }

  // Compare-and-swap: overwrite only the object we read, or create it only
  // if it still does not exist. R2 returns null (it does not throw) when the
  // precondition fails, meaning another write won the race.
  const options = {
    onlyIf: existing._etag
      ? { etagMatches: existing._etag }
      : new Headers({ 'If-None-Match': '*' }),
  };
  delete next._etag;
  if (encodeText(JSON.stringify(next)).length > MAX_STATE_BYTES) {
    throw httpError(413, `State too large (max ${MAX_STATE_BYTES} bytes)`);
  }

  let stored;
  try {
    stored = await writeObject(bucket, getStateKey(appId), next, options);
  } catch (err) {
    if (!isPreconditionFailure(err)) throw err;
    stored = null;
  }
  // Nothing was stored: another write won the race. Backup b must not get
  // this state, so stop here.
  if (stored === null) {
    throw httpError(409, 'Revision conflict (ETag mismatch)');
  }

  // The state is stored; a failed backup must not turn this into an error
  // (the client would retry and hit a revision conflict).
  try {
    await maybeRotateBackupB(bucket, appId, existing);
    await maybeRunScheduledBackupA(bucket, appId, next);
  } catch (err) {
    console.error('Backup after state write failed', err);
  }

  return next;
}
