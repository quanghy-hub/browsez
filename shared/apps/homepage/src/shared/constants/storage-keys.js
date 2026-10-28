export const STORAGE_KEYS = {
  links: 'links',
  groups: 'groups',
  settings: 'settings',
  profiles: 'profiles',
  syncWorkerUrl: 'syncWorkerUrl',
  syncApiCode: 'syncApiCode',
  syncProfile: 'syncProfile',
  syncDelaySeconds: 'syncDelaySeconds',
  syncReady: 'syncReady',
  syncRevision: 'syncRevision',
  syncPending: 'syncPending',
  // Time of the last successful pull, so opening many new tabs does not re-download the state each time.
  syncLastPullAt: 'syncLastPullAt',
  syncStatus: 'syncStatus',
  syncStatusType: 'syncStatusType',
  syncVerifyStatus: 'syncVerifyStatus',
  syncVerifyStatusType: 'syncVerifyStatusType',
  // Legacy single-blob favicon cache; migrated to per-icon keys on load.
  faviconCache: 'faviconCache',
  faviconEntryPrefix: 'favicon:',
  faviconGcAt: 'faviconGcAt',
  deletedMap: 'deletedMap',
  deletedGroupsMap: 'deletedGroupsMap',
  groupsCreatedMap: 'groupsCreatedMap',
  // Stamped on every app-data write so each tab can ignore its own writes.
  lastWriter: 'lastWriter'
};
