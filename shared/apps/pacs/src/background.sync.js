/* global BrowsezSyncOrchestration */

// pacs half of the cloud sync. The orchestration itself is shared with
// session in shared/sync-core/sync-orchestration.global.js: bootstrap,
// auto-sync loop, push/pull, conflict retries and the storage writes all live
// there. This file keeps only what pacs does differently.

// The API code lives in chrome.storage.session, so it is gone after a browser
// restart and the user is asked for it again. Builds that kept it in local
// storage are migrated on first use.
async function getSyncApiCode() {
  const sessionRes = await chrome.storage.session.get(SYNC_API_CODE_KEY);
  if (sessionRes && sessionRes[SYNC_API_CODE_KEY]) {
    return sessionRes[SYNC_API_CODE_KEY];
  }
  const localRes = await chrome.storage.local.get(SYNC_API_CODE_KEY);
  const legacyCode = localRes ? localRes[SYNC_API_CODE_KEY] : "";
  if (legacyCode) {
    await chrome.storage.session.set({ [SYNC_API_CODE_KEY]: legacyCode });
    await chrome.storage.local.remove(SYNC_API_CODE_KEY);
  }
  return legacyCode || "";
}

BrowsezSyncOrchestration.install({
  getSyncApiCode,
  // The API code lives in session storage only, so it is gone after a
  // browser restart. Say so instead of silently not syncing.
  apiCodeMissingMessage:
    "Auto sync paused: enter the API code again (it is cleared when the browser restarts).",
});
