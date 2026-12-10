/* global BrowsezSyncOrchestration */

// pacs half of the cloud sync. The orchestration itself is shared with
// session in shared/sync-core/sync-orchestration.global.js: bootstrap,
// auto-sync loop, push/pull, conflict retries and the storage writes all live
// there. This file keeps only what pacs does differently.

// The API code lives in chrome.storage.local so auto-sync keeps working
// after a browser restart. It only lets a device talk to the Worker; the
// data stays end-to-end encrypted, and the keys that open it are already
// in local storage. Builds that kept it in session storage are migrated.
async function getSyncApiCode() {
  const localRes = await chrome.storage.local.get(SYNC_API_CODE_KEY);
  if (localRes && localRes[SYNC_API_CODE_KEY]) {
    return localRes[SYNC_API_CODE_KEY];
  }
  const sessionRes = await chrome.storage.session.get(SYNC_API_CODE_KEY);
  const legacyCode = sessionRes ? sessionRes[SYNC_API_CODE_KEY] : "";
  if (legacyCode) {
    await chrome.storage.local.set({ [SYNC_API_CODE_KEY]: legacyCode });
    await chrome.storage.session.remove(SYNC_API_CODE_KEY);
  }
  return legacyCode || "";
}

BrowsezSyncOrchestration.install({
  getSyncApiCode,
  apiCodeMissingMessage: "Auto sync paused: enter the API code in settings.",
});
