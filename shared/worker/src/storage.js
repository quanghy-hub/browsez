import {
  asArray,
  asObject,
  getLocalDateParts,
  httpError,
  APP_ID_PATTERN,
  STATE_VERSION,
} from './utils.js';
import {
  BACKUP_B_MIN_AGE_MS,
  DELETED_MAP_TTL_MS,
  DEFAULT_BACKUP_A_HOUR,
  DEFAULT_BACKUP_A_TIME_ZONE,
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

// Merges name → timestamp maps (group tombstones and group creation
// times), keeping the newest timestamp per name and pruning old entries.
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

// A group name stays alive unless its newest tombstone is at least as new as
// its newest (re-)creation, so deleting or renaming a group away does not
// block creating that name again later.
export function isGroupAlive(name, deletedGroupsMap, groupsCreatedMap) {
  const deletedAt = deletedGroupsMap[name];
  if (!deletedAt) return true;
  return (groupsCreatedMap[name] || 0) > deletedAt;
}

export async function readState(bucket, appId) {
  const object = await bucket.get(getStateKey(appId));
  if (!object) return normalizeStoredState(null, appId);

  let state;
  try {
    state = normalizeStoredState(await object.json(), appId);
  } catch {
    // Unreadable state still has an etag, so the next write can replace it.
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
  } catch {
    return null;
  }
}

// Returns the R2 put() result: null when an `onlyIf` precondition failed and
// nothing was stored.
export async function writeObject(bucket, key, state, options = {}) {
  return bucket.put(key, JSON.stringify(state, null, 2), {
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
  const existingBackup = await readBackup(bucket, appId, 'a');
  const timeZone = normalizeTimeZone(snapshot.backupATimeZone);
  const { dateKey, hour } = getLocalDateParts(now, timeZone);
  if (hour !== DEFAULT_BACKUP_A_HOUR) {
    return;
  }
  if (existingBackup?.backupADateKey === dateKey) return;

  await writeBackup(bucket, appId, 'a', snapshot, now);
}

// Backup b holds the state from before a write and is refreshed at most once per BACKUP_B_MIN_AGE_MS,
// so an accidental change (a deleted group) that was just pushed can still be undone from it.
export async function maybeRotateBackupB(bucket, appId, previous, now = new Date()) {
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
      if (!match) continue;
      const appId = match[1];
      const snapshot = await readState(bucket, appId);
      if (snapshot?.revision > 0) {
        await maybeRunScheduledBackupA(bucket, appId, snapshot, now);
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
  const groups = asObject(payload.groups);
  const profileId = String(payload.profileId || '').toLowerCase();

  if (profileId && !APP_ID_PATTERN.test(profileId)) {
    throw httpError(400, 'Invalid profileId');
  }

  const incomingProfiles = profileId ? [payload.profile] : Object.values(asObject(payload.profiles));
  if (incomingProfiles.some(isPlaintextSessionProfile)) {
    throw httpError(400, 'Session profiles must be end-to-end encrypted');
  }

  if (Number.isSafeInteger(payload.baseRevision) && payload.baseRevision !== existing.revision) {
    throw httpError(409, 'Revision conflict');
  }

  const nextDeletedMap = mergeDeletedMap(existing.deletedMap, asObject(payload.deletedMap));
  const nextDeletedGroupsMap = mergeDeletedNamesMap(
    existing.deletedGroupsMap,
    asObject(payload.deletedGroupsMap)
  );
  // Clients that predate groupsCreatedMap simply do not send it.
  const nextGroupsCreatedMap = mergeDeletedNamesMap(
    existing.groupsCreatedMap,
    asObject(payload.groupsCreatedMap)
  );
  const groupAlive = (name) => isGroupAlive(name, nextDeletedGroupsMap, nextGroupsCreatedMap);

  let nextGroups;
  if (Object.prototype.hasOwnProperty.call(payload, 'groups')) {
    const incomingList = asArray(groups.list).filter(
      (name) => typeof name === 'string' && name && groupAlive(name)
    );
    const existingList = asArray(existing.groups?.list).filter(groupAlive);
    const incomingOrderAt = Number.isSafeInteger(groups.orderUpdatedAt) ? groups.orderUpdatedAt : 0;
    const existingOrderAt = existing.groups?.orderUpdatedAt || 0;
    // The client's order wins when it was built on the current revision (a stale base is a 409 above)
    // or when it is newer; groups only the other side has are appended, so none is ever dropped.
    const clientOrderWins = Number.isSafeInteger(payload.baseRevision) || incomingOrderAt > existingOrderAt;
    const [primary, secondary] = clientOrderWins ? [incomingList, existingList] : [existingList, incomingList];
    nextGroups = {
      list: [...new Set([...primary, ...secondary])],
      pinned: asArray(groups.pinned),
      selected: typeof groups.selected === 'string' ? groups.selected : '',
      orderUpdatedAt: Math.max(incomingOrderAt, existingOrderAt),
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
    next.profiles[profileId] = normalizeProfile(payload.profile, groups);
  } else {
    Object.entries(asObject(payload.profiles)).forEach(([id, profile]) => {
      if (APP_ID_PATTERN.test(id)) {
        next.profiles[id] = normalizeProfile(profile, groups);
      }
    });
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
