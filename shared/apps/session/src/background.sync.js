/* global BrowsezSyncOrchestration, applyDecodedCloudProfile, decryptCloudProfile */

// Session half of the cloud sync. The orchestration itself is shared with
// pacs in shared/sync-core/sync-orchestration.global.js: bootstrap, auto-sync
// loop, push/pull, conflict retries and the storage writes all live there.
// This file keeps only what session does differently.

// The API code lives in chrome.storage.local so auto-sync keeps working
// after a browser restart. It only lets a device talk to the Worker; the
// data stays end-to-end encrypted, and the keys that open it are already in
// local storage. Builds that kept it in session storage are migrated.
// chrome.storage.session is absent on some Android forks; fall back to an
// in-memory store so get/set/remove keep working for this SW's lifetime
// instead of throwing. Identical helpers live in the sibling background
// files (duplicate function declarations in one realm are harmless).
function browsezSessionArea() {
  try {
    return globalThis.chrome?.storage?.session || null;
  } catch {
    return null;
  }
}
function browsezSessionFallbackStore() {
  return (globalThis.__browsezSessionFallback ??= {});
}
async function browsezSessionGet(key) {
  const area = browsezSessionArea();
  if (area) return area.get(key);
  const store = browsezSessionFallbackStore();
  return Object.prototype.hasOwnProperty.call(store, key) ? { [key]: store[key] } : {};
}
async function browsezSessionSet(items) {
  const area = browsezSessionArea();
  if (area) return area.set(items);
  Object.assign(browsezSessionFallbackStore(), items);
}
async function browsezSessionRemove(keys) {
  const area = browsezSessionArea();
  if (area) return area.remove(keys);
  const store = browsezSessionFallbackStore();
  (Array.isArray(keys) ? keys : [keys]).forEach((key) => delete store[key]);
}

async function getSyncApiCode() {
  const localRes = await chrome.storage.local.get(SYNC_API_CODE_KEY);
  if (localRes && localRes[SYNC_API_CODE_KEY]) {
    return localRes[SYNC_API_CODE_KEY];
  }
  const sessionRes = await browsezSessionGet(SYNC_API_CODE_KEY);
  const sessionCode = sessionRes ? sessionRes[SYNC_API_CODE_KEY] : "";
  if (sessionCode) {
    await chrome.storage.local.set({ [SYNC_API_CODE_KEY]: sessionCode });
    await browsezSessionRemove(SYNC_API_CODE_KEY);
  }
  return sessionCode || "";
}

BrowsezSyncOrchestration.install({
  getSyncApiCode,
  apiCodeMissingMessage: "Auto sync paused: enter the API code in settings.",
});

// Restore from a Worker backup in two steps: without `confirm` it only
// describes the backup; with it, the backup replaces this profile and the
// next auto-sync pushes it to the other devices. Session is the only app with
// this A/B restore UI; the Worker fills the slots on every state write.
async function cloudflareRestoreBackup(
  workerUrl,
  apiCode,
  slot,
  confirm = false,
) {
  if (!workerUrl || !String(workerUrl).trim()) throw new Error("Worker URL is required");
  if (!apiCode || !String(apiCode).trim()) throw new Error("API Code is required");
  if (slot !== "a" && slot !== "b") throw new Error("Unknown backup.");

  const backup = await fetchCloudflareBackup(workerUrl, apiCode, slot);
  const profileId = await getActiveProfileId();
  const cloudProfile = backup?.profiles?.[profileId];
  if (!cloudProfile) {
    throw new Error(`Backup ${slot.toUpperCase()} has no ${profileId} profile.`);
  }
  // Backups are intentionally older snapshots than the latest sync baseline.
  const profile = await decryptCloudProfile(cloudProfile, profileId, {
    allowOlderSeq: true,
  });
  const sites = normalizeState({
    sites: Array.isArray(profile?.sites) ? profile.sites : [],
  }).sites;
  const summary = {
    slot,
    profileId,
    savedAt: backup.backupUpdatedAt || backup.updatedAt || null,
    sites: sites.length,
    sessions: sites.reduce(
      (total, site) => total + site.sessions.filter(sessionHasData).length,
      0,
    ),
  };
  if (!confirm) {
    return { restored: false, summary };
  }

  const state = await applyDecodedCloudProfile(profileId, profile);
  scheduleAutoSync();
  return { restored: true, summary, state };
}
